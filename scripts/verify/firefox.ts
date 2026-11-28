import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { type BrowserContext, firefox, type Page } from "playwright-core";

import type { RuntimeIssue } from "./browser";
import {
    FIXTURE_WEBSOCKET_HANDLER,
    handleUsageFixtureRequest,
    installPlatformRoutes,
    REALTIME_MODULE_WORKER_EXPECTED_BYTES,
    REALTIME_WS_EXPECTED_BYTES,
    resolveFixtureTarget,
    upgradeFixtureWebSocket,
} from "./fixtures";
import type { SmokeReport, SmokeStepResult } from "./smoke";

const FIREFOX_ADDON_ID = "tubesize@mohammedsayed.dev";
const EXPECTED_USAGE_BYTES = 570_000;
const EXPECTED_DOWNLOAD_BYTES = 200_000;
const EXPECTED_TOTAL_USAGE_BYTES = EXPECTED_USAGE_BYTES + EXPECTED_DOWNLOAD_BYTES;

interface RdpMessage {
    from?: string;
    type?: string;
    applicationType?: string;
    addonsActor?: string;
    actor?: string;
    addon?: { id?: string };
    addons?: FirefoxAddonDescriptor[];
    target?: FirefoxTargetDescriptor;
    resultID?: string;
    result?: unknown;
    exceptionMessage?: string;
    error?: string;
    message?: string;
    array?: Array<[string, Array<Record<string, unknown>>]>;
}

interface FirefoxAddonDescriptor {
    id: string;
    actor: string;
    manifestURL: string;
    backgroundScriptStatus?: string;
    warnings?: string[];
}

interface FirefoxTargetDescriptor {
    actor: string;
    url?: string;
    consoleActor?: string;
    isFallbackExtensionDocument?: boolean;
}

export interface FirefoxExtensionSession {
    extId: string;
    baseUrl: string;
    profileDir: string;
    context: BrowserContext;
    page: Page;
    addon: FirefoxAddonDescriptor;
    issues: RuntimeIssue[];
    evalBg: <T = unknown>(expression: string) => Promise<T>;
    evalInUrlTarget: <T = unknown>(
        urlSubstring: string,
        expression: string,
        timeoutMs?: number,
    ) => Promise<T>;
    close: () => Promise<void>;
}

export function findFirefoxExecutable(): string | null {
    if (process.env.FIREFOX_PATH && existsSync(process.env.FIREFOX_PATH)) {
        return process.env.FIREFOX_PATH;
    }
    for (const cache of [
        join(homedir(), ".cache", "ms-playwright"),
        join(homedir(), "Library", "Caches", "ms-playwright"),
    ]) {
        if (!existsSync(cache)) continue;
        const dirs = readdirSync(cache)
            .filter((n) => /^firefox-\d+$/.test(n))
            .sort((a, b) => Number(b.slice(8)) - Number(a.slice(8)));
        for (const d of dirs) {
            for (const rel of [
                "firefox/firefox",
                "firefox/Nightly.app/Contents/MacOS/firefox",
                "firefox/firefox.exe",
            ]) {
                const full = join(cache, d, rel);
                if (existsSync(full)) return full;
            }
        }
    }
    const playwrightDefault = firefox.executablePath();
    if (playwrightDefault && existsSync(playwrightDefault)) return playwrightDefault;
    return null;
}

async function getFreePort(): Promise<number> {
    return await new Promise((res, rej) => {
        const srv = createServer();
        srv.once("error", rej);
        srv.listen(0, "127.0.0.1", () => {
            const addr = srv.address();
            const port = typeof addr === "object" && addr ? addr.port : 0;
            srv.close((err) => (err ? rej(err) : res(port)));
        });
    });
}

class FirefoxRdpClient {
    private readonly socket: Socket;
    private buf = Buffer.alloc(0);
    private readonly listeners = new Set<(msg: RdpMessage) => void>();
    private closed = false;

    private constructor(socket: Socket) {
        this.socket = socket;
        socket.on("close", () => {
            this.closed = true;
        });
        socket.on("data", (chunk: Buffer) => {
            this.buf = Buffer.concat([this.buf, chunk]);
            while (true) {
                const colon = this.buf.indexOf(0x3a);
                if (colon === -1) break;
                const len = Number(this.buf.subarray(0, colon).toString("ascii"));
                if (!Number.isFinite(len) || len < 0 || this.buf.length < colon + 1 + len) break;
                const raw = this.buf.subarray(colon + 1, colon + 1 + len).toString("utf8");
                this.buf = this.buf.subarray(colon + 1 + len);
                let msg: RdpMessage;
                try {
                    msg = JSON.parse(raw) as RdpMessage;
                } catch {
                    continue;
                }
                for (const fn of this.listeners) fn(msg);
            }
        });
    }

    static async connect(port: number, timeoutMs = 15_000): Promise<FirefoxRdpClient> {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            try {
                const socket = connect({ host: "127.0.0.1", port });
                const client = new FirefoxRdpClient(socket);
                let onError: ((err: Error) => void) | null = null;
                try {
                    await new Promise<void>((res, rej) => {
                        onError = (err: Error) => rej(err);
                        socket.once("error", onError);
                        void client
                            .waitFor((m) => Boolean(m.applicationType), 5_000)
                            .then(() => {
                                res();
                                return undefined;
                            })
                            .catch(rej);
                    });
                    if (onError) socket.off("error", onError);
                    socket.on("error", () => {});
                    return client;
                } catch (err) {
                    if (onError) socket.off("error", onError);
                    socket.destroy();
                    throw err;
                }
            } catch (err) {
                const code = (err as { code?: string } | null)?.code;
                if (code === "ECONNREFUSED" || code === "ECONNRESET") {
                    await Bun.sleep(150);
                    continue;
                }
                throw err;
            }
        }
        throw new Error(`Timed out connecting to Firefox RDP on 127.0.0.1:${port}`);
    }

    onMessage(fn: (msg: RdpMessage) => void): void {
        this.listeners.add(fn);
    }

    send(packet: Record<string, unknown>): void {
        if (this.closed) throw new Error("Firefox RDP connection is closed.");
        const payload = Buffer.from(JSON.stringify(packet), "utf8");
        const header = Buffer.from(`${payload.length}:`, "ascii");
        this.socket.write(Buffer.concat([header, payload]));
    }

    waitFor(pred: (msg: RdpMessage) => boolean, timeoutMs = 10_000): Promise<RdpMessage> {
        return new Promise((res, rej) => {
            const timer = setTimeout(() => {
                this.listeners.delete(onMsg);
                rej(new Error("Timed out waiting for Firefox RDP response."));
            }, timeoutMs);
            const onMsg = (msg: RdpMessage) => {
                if (!pred(msg)) return;
                clearTimeout(timer);
                this.listeners.delete(onMsg);
                res(msg);
            };
            this.listeners.add(onMsg);
        });
    }

    async request(
        packet: { to: string; type: string } & Record<string, unknown>,
        timeoutMs = 10_000,
    ): Promise<RdpMessage> {
        const reply = this.waitFor((m) => m.from === packet.to, timeoutMs);
        this.send(packet);
        const msg = await reply;
        if (msg.error) {
            throw new Error(
                `Firefox RDP ${packet.type} failed: ${msg.error}${msg.message ? ` (${msg.message})` : ""}`,
            );
        }
        return msg;
    }

    async evalJson<T = unknown>(
        consoleActor: string,
        expression: string,
        timeoutMs = 10_000,
    ): Promise<T> {
        const wrapped = `(async () => JSON.stringify(await (${expression})))()`;
        let expectedResultId: string | undefined;
        const bufferedResults: RdpMessage[] = [];
        let resolveResult: ((msg: RdpMessage) => void) | null = null;
        let rejectResult: ((err: Error) => void) | null = null;

        const onMsg = (m: RdpMessage) => {
            if (m.type !== "evaluationResult" || m.from !== consoleActor) return;
            if (expectedResultId !== undefined) {
                if (m.resultID === expectedResultId && resolveResult) {
                    const done = resolveResult;
                    resolveResult = null;
                    done(m);
                }
            } else {
                bufferedResults.push(m);
            }
        };
        this.listeners.add(onMsg);

        const evPromise = new Promise<RdpMessage>((res, rej) => {
            resolveResult = res;
            rejectResult = rej;
        });
        const timer = setTimeout(() => {
            if (rejectResult) {
                const fail = rejectResult;
                rejectResult = null;
                resolveResult = null;
                fail(
                    new Error(`Timed out waiting for Firefox evaluationResult on ${consoleActor}.`),
                );
            }
        }, timeoutMs);

        try {
            const reply = await this.request(
                {
                    to: consoleActor,
                    type: "evaluateJSAsync",
                    text: wrapped,
                    mapped: { await: true },
                },
                timeoutMs,
            );
            expectedResultId = reply.resultID;
            const buffered = bufferedResults.find(
                (m) => !expectedResultId || m.resultID === expectedResultId,
            );
            const ev = buffered ?? (await evPromise);
            if (ev.exceptionMessage) {
                throw new Error(`Firefox target evaluation threw: ${ev.exceptionMessage}`);
            }
            if (typeof ev.result === "string") {
                return JSON.parse(ev.result) as T;
            }
            if (
                ev.result &&
                typeof ev.result === "object" &&
                (ev.result as { type?: string }).type === "longString" &&
                typeof (ev.result as { actor?: string }).actor === "string" &&
                typeof (ev.result as { length?: number }).length === "number"
            ) {
                const ls = ev.result as { actor: string; length: number };
                const full = await this.request(
                    { to: ls.actor, type: "substring", start: 0, end: ls.length },
                    timeoutMs,
                );
                const str = (full as unknown as { substring?: string }).substring ?? "";
                return JSON.parse(str) as T;
            }
            return ev.result as T;
        } finally {
            clearTimeout(timer);
            this.listeners.delete(onMsg);
        }
    }

    close(): void {
        if (this.closed) return;
        this.closed = true;
        this.socket.end();
    }
}

function attachFirefoxPageListeners(p: Page, baseUrl: string, issues: RuntimeIssue[]): void {
    p.on("pageerror", (err) => {
        issues.push({
            source: "page",
            level: "exception",
            message: err.stack ?? err.message,
        });
    });
    p.on("console", (m) => {
        if (m.type() === "error") {
            issues.push({ source: "page", level: "error", message: m.text() });
        }
    });
    p.on("requestfailed", (req) => {
        const err = req.failure()?.errorText ?? "unknown";
        if (req.url().startsWith(baseUrl) && !/NS_BINDING_ABORTED/i.test(err)) {
            issues.push({
                source: "network",
                level: "error",
                message: `${req.url()}: ${err}`,
            });
        }
    });
}

function recordRdpResourceIssues(msg: RdpMessage, issues: RuntimeIssue[]): void {
    if (msg.type !== "resources-available-array" || !Array.isArray(msg.array)) return;
    for (const [kind, items] of msg.array) {
        if (!Array.isArray(items)) continue;
        if (kind === "error-message") {
            for (const item of items) {
                const pe = item.pageError as
                    | {
                          error?: boolean;
                          exception?: boolean;
                          category?: string;
                          errorMessage?: string;
                      }
                    | undefined;
                if (!pe || (!pe.error && !pe.exception)) continue;
                const text = pe.errorMessage ?? "";
                // Zod v4 probes eval/new Function once inside try/catch for JIT support;
                // Firefox logs the blocked CSP probe as an error-message even though it is caught.
                if (pe.category === "CSP" || text.startsWith("Content-Security-Policy:")) {
                    continue;
                }
                issues.push({
                    source: "service-worker",
                    level: "exception",
                    message: text || "Uncaught Firefox extension exception",
                });
            }
        } else if (kind === "console-message") {
            for (const item of items) {
                if (item.level !== "error") continue;
                const args = Array.isArray(item.arguments)
                    ? item.arguments.map((a) => (typeof a === "string" ? a : JSON.stringify(a)))
                    : [];
                issues.push({
                    source: "service-worker",
                    level: "error",
                    message: args.join(" ") || "Firefox extension console.error()",
                });
            }
        }
    }
}

export async function launchFirefoxExtension(
    extDir: string,
    timeoutMs = 30_000,
): Promise<FirefoxExtensionSession> {
    const absExt = resolve(extDir);
    const firefoxPath = findFirefoxExecutable();
    if (!firefoxPath) {
        throw new Error(
            'Firefox not found. Run "bunx playwright-core install firefox" or set FIREFOX_PATH.',
        );
    }

    const safeTmp =
        process.platform !== "win32" && tmpdir().length > 40 && existsSync("/tmp")
            ? "/tmp"
            : tmpdir();
    const profileDir = mkdtempSync(join(safeTmp, "ts-verify-ff-"));
    const downloadsDir = join(profileDir, "downloads");
    mkdirSync(downloadsDir, { recursive: true });
    const rdpPort = await getFreePort();

    const context = await firefox.launchPersistentContext(profileDir, {
        executablePath: firefoxPath,
        headless: true,
        args: ["-start-debugger-server", String(rdpPort)],
        firefoxUserPrefs: {
            "devtools.debugger.remote-enabled": true,
            "devtools.debugger.prompt-connection": false,
            "devtools.chrome.enabled": true,
            "xpinstall.signatures.required": false,
            "extensions.manifestV3.enabled": true,
            "browser.download.folderList": 2,
            "browser.download.dir": downloadsDir,
            "browser.download.useDownloadDir": true,
            "browser.helperApps.neverAsk.saveToDisk": "application/octet-stream",
        },
        env: { ...process.env, TMPDIR: safeTmp },
        viewport: { width: 1280, height: 800 },
        acceptDownloads: true,
    });

    let rdp: FirefoxRdpClient | null = null;
    let closed = false;
    const close = async () => {
        if (closed) return;
        closed = true;
        rdp?.close();
        try {
            await context.close();
        } catch {
            // Context already closed.
        }
        try {
            rmSync(profileDir, { recursive: true, force: true });
        } catch {
            // Best-effort profile cleanup.
        }
    };

    try {
        rdp = await FirefoxRdpClient.connect(rdpPort, Math.min(timeoutMs, 15_000));
        const issues: RuntimeIssue[] = [];
        const targets: FirefoxTargetDescriptor[] = [];

        rdp.onMessage((msg) => {
            if (msg.type === "target-available-form" && msg.target) {
                targets.push(msg.target);
            }
            recordRdpResourceIssues(msg, issues);
        });

        const root = await rdp.request({ to: "root", type: "getRoot" });
        if (!root.addonsActor) {
            throw new Error("Firefox RDP did not expose addonsActor.");
        }
        await rdp.request({
            to: root.addonsActor,
            type: "installTemporaryAddon",
            addonPath: absExt,
        });

        const list = await rdp.request({ to: "root", type: "listAddons" });
        const addon = list.addons?.find((a) => a.id === FIREFOX_ADDON_ID);
        if (!addon) {
            throw new Error(`Installed add-on "${FIREFOX_ADDON_ID}" not found in Firefox RDP.`);
        }
        const baseUrl = addon.manifestURL.replace(/manifest\.json$/, "");

        const watcher = await rdp.request({
            to: addon.actor,
            type: "getWatcher",
            isServerTargetSwitchingEnabled: true,
        });
        if (!watcher.actor) {
            throw new Error("Firefox RDP addon descriptor did not expose a watcher actor.");
        }
        await rdp.request({ to: watcher.actor, type: "watchTargets", targetType: "frame" });
        await rdp.request({
            to: watcher.actor,
            type: "watchResources",
            resourceTypes: ["console-message", "error-message"],
        });

        const findTarget = (urlSubstring: string): FirefoxTargetDescriptor | undefined => {
            for (let i = targets.length - 1; i >= 0; i--) {
                const t = targets[i];
                if (
                    t &&
                    !t.isFallbackExtensionDocument &&
                    typeof t.url === "string" &&
                    t.url.includes(urlSubstring) &&
                    typeof t.consoleActor === "string"
                ) {
                    return t;
                }
            }
            return undefined;
        };

        const waitForTarget = async (
            urlSubstring: string,
            waitMs = 10_000,
        ): Promise<FirefoxTargetDescriptor> => {
            const deadline = Date.now() + waitMs;
            while (Date.now() < deadline) {
                const found = findTarget(urlSubstring);
                if (found) return found;
                await Bun.sleep(100);
            }
            throw new Error(
                `Timed out waiting for Firefox extension target matching "${urlSubstring}" (saw: ${JSON.stringify(targets.map((t) => t.url))})`,
            );
        };

        const bgTarget = await waitForTarget("_generated_background_page.html", timeoutMs);
        const bgConsoleActor = bgTarget.consoleActor!;

        for (const p of context.pages()) attachFirefoxPageListeners(p, baseUrl, issues);
        context.on("page", (p) => attachFirefoxPageListeners(p, baseUrl, issues));
        const page = context.pages()[0] ?? (await context.newPage());

        const rdpClient = rdp;
        const evalBg = async <T = unknown>(expression: string): Promise<T> =>
            await rdpClient.evalJson<T>(bgConsoleActor, expression, 10_000);

        const evalInUrlTarget = async <T = unknown>(
            urlSubstring: string,
            expression: string,
            waitMs = 10_000,
        ): Promise<T> => {
            const target = await waitForTarget(urlSubstring, waitMs);
            return await rdpClient.evalJson<T>(target.consoleActor!, expression, waitMs);
        };

        return {
            extId: addon.id,
            baseUrl,
            profileDir,
            context,
            page,
            addon,
            issues,
            evalBg,
            evalInUrlTarget,
            close,
        };
    } catch (err) {
        await close();
        throw err;
    }
}

async function pollUntil<T>(
    fn: () => Promise<T>,
    predicate: (value: T) => boolean,
    opts: { timeoutMs: number; intervalMs?: number; description: string },
): Promise<T> {
    const intervalMs = opts.intervalMs ?? 150;
    const deadline = Date.now() + opts.timeoutMs;
    let lastValue: T | undefined;
    let hasValue = false;
    while (true) {
        lastValue = await fn();
        hasValue = true;
        if (predicate(lastValue)) return lastValue;
        if (Date.now() >= deadline) break;
        await Bun.sleep(intervalMs);
    }
    throw new Error(
        `Timed out waiting for ${opts.description} (last observed: ${hasValue ? JSON.stringify(lastValue) : "none"})`,
    );
}

interface FirefoxDbSnapshot {
    siteUsageDays: number;
    todayUsage: Record<string, number>;
    todayWatchHistory: Record<string, number>;
    badge: string;
}

async function readFirefoxDbAndBadge(session: FirefoxExtensionSession): Promise<FirefoxDbSnapshot> {
    return await session.evalBg<FirefoxDbSnapshot>(`(async () => {
        const today = new Intl.DateTimeFormat("en-CA").format(new Date());
        const badge = await browser.action.getBadgeText({});
        const db = await new Promise((res, rej) => {
            const r = indexedDB.open("TubeSize");
            r.onsuccess = () => res(r.result);
            r.onerror = () => rej(r.error);
        });
        try {
            const readAll = (store) =>
                db.objectStoreNames.contains(store)
                    ? new Promise((res, rej) => {
                          const req = db.transaction(store, "readonly").objectStore(store).getAll();
                          req.onsuccess = () => res(req.result);
                          req.onerror = () => rej(req.error);
                      })
                    : Promise.resolve([]);
            const [siteRows, watchRows] = await Promise.all([
                readAll("siteUsage"),
                readAll("watchHistory"),
            ]);
            const todaySite = siteRows.find((r) => r.day === today)?.usage ?? {};
            const todayWatch = watchRows.find((r) => r.day === today)?.videos ?? {};
            return {
                siteUsageDays: siteRows.length,
                todayUsage: todaySite,
                todayWatchHistory: todayWatch,
                badge,
            };
        } finally {
            db.close();
        }
    })()`);
}

async function clearFirefoxDbAndBadge(session: FirefoxExtensionSession): Promise<void> {
    await session.evalBg(`(async () => {
        const db = await new Promise((res, rej) => {
            const r = indexedDB.open("TubeSize");
            r.onsuccess = () => res(r.result);
            r.onerror = () => rej(r.error);
        });
        try {
            const stores = ["siteUsage", "watchHistory", "videoMetaData", "downloadCheckpoints"].filter((s) =>
                db.objectStoreNames.contains(s),
            );
            if (stores.length > 0) {
                const tx = db.transaction(stores, "readwrite");
                await Promise.all(
                    stores.map(
                        (s) =>
                            new Promise((res, rej) => {
                                const req = tx.objectStore(s).clear();
                                req.onsuccess = () => res(undefined);
                                req.onerror = () => rej(req.error);
                            }),
                    ),
                );
            }
        } finally {
            db.close();
        }
        await browser.action.setBadgeText({ text: "" });
        return true;
    })()`);
}

export async function runFirefoxSmoke(opts: {
    extDir: string;
    timeoutMs: number;
}): Promise<SmokeReport> {
    const suiteStartedAt = performance.now();
    let server: Bun.Server<undefined> | null = null;
    let session: FirefoxExtensionSession | null = null;

    const cleanup = async () => {
        if (server) {
            await server.stop(true).catch(() => {});
            server = null;
        }
        if (session) {
            await session.close();
            session = null;
        }
    };

    try {
        server = Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            websocket: FIXTURE_WEBSOCKET_HANDLER,
            fetch(req, srv) {
                if (upgradeFixtureWebSocket(req, srv)) return undefined;
                return handleUsageFixtureRequest(req) ?? new Response("Not found", { status: 404 });
            },
        });
        const serverPort = server.port ?? 0;
        if (!serverPort) throw new Error("Firefox smoke fixture server failed to bind.");

        session = await launchFirefoxExtension(opts.extDir, opts.timeoutMs);
        const activeSession = session;
        const { context, page, issues, addon } = activeSession;
        await installPlatformRoutes(context);

        const steps: SmokeStepResult[] = [];
        const runStep = async (name: string, fn: () => Promise<string>) => {
            const startedAt = performance.now();
            const issueStart = issues.length;
            let detail = "";
            let error: string | undefined;
            try {
                detail = await fn();
            } catch (err) {
                error = err instanceof Error ? err.message : String(err);
            }
            const stepIssues = issues.slice(issueStart);
            if (!error && stepIssues.length > 0) {
                error = `${stepIssues.length} runtime issue(s): ${stepIssues.map((i) => `${i.source}/${i.level}: ${i.message}`).join("; ")}`;
            }
            steps.push({
                name,
                passed: !error,
                durationMs: Math.round(performance.now() - startedAt),
                detail,
                ...(error ? { error } : {}),
                issues: stepIssues,
            });
        };

        // 1. MV3 boot, permissions parity, and clean background state
        await runStep("firefox-boot-and-perms", async () => {
            if (addon.backgroundScriptStatus !== "RUNNING") {
                throw new Error(
                    `Expected Firefox backgroundScriptStatus="RUNNING", got ${String(addon.backgroundScriptStatus)}`,
                );
            }
            if ((addon.warnings?.length ?? 0) > 0) {
                throw new Error(`Unexpected manifest warnings: ${JSON.stringify(addon.warnings)}`);
            }
            const perms = await activeSession.evalBg<{
                permissions: string[];
                origins: string[];
            }>(`browser.permissions.getAll()`);
            if (perms.permissions.includes("favicon")) {
                throw new Error(
                    "Firefox build should not request Chromium-only favicon permission.",
                );
            }
            for (const required of [
                "activeTab",
                "alarms",
                "downloads",
                "scripting",
                "storage",
                "webRequest",
            ]) {
                if (!perms.permissions.includes(required)) {
                    throw new Error(`Missing Firefox permission "${required}"`);
                }
            }
            if (!perms.origins.includes("<all_urls>")) {
                throw new Error(
                    `Missing <all_urls> host permission: ${JSON.stringify(perms.origins)}`,
                );
            }
            return `MV3 event page RUNNING, ${perms.permissions.length} permissions (no favicon), <all_urls> granted`;
        });

        // 2. Usage tracking (webRequest without extraHeaders + MAIN/ISOLATED observers + downloads)
        await runStep("usage-tracking", async () => {
            await clearFirefoxDbAndBadge(activeSession);
            const target = resolveFixtureTarget("fixture:usage-site", serverPort);
            const origin = new URL(target.url).origin;
            await page.goto(target.url, { waitUntil: "domcontentloaded" });
            await page.locator("#btn-all").click();
            await page.waitForFunction(
                () =>
                    (document.getElementById("usage-status")?.textContent ?? "").includes(
                        "Done: 570000 bytes expected",
                    ),
                undefined,
                { timeout: 10_000 },
            );

            const snap1 = await pollUntil(
                () => readFirefoxDbAndBadge(activeSession),
                (s) => s.todayUsage[origin] === EXPECTED_USAGE_BYTES && s.badge === "570K",
                {
                    timeoutMs: 8_000,
                    description: `todayUsage[${origin}] === ${EXPECTED_USAGE_BYTES} and badge === "570K"`,
                },
            );

            await page.locator("#btn-download").click();
            await page.waitForFunction(
                () =>
                    (document.getElementById("usage-status")?.textContent ?? "").includes(
                        "Download 200000 triggered",
                    ),
                undefined,
                { timeout: 5_000 },
            );
            const snap2 = await pollUntil(
                () => readFirefoxDbAndBadge(activeSession),
                (s) => s.todayUsage[origin] === EXPECTED_TOTAL_USAGE_BYTES && s.badge === "770K",
                {
                    timeoutMs: 8_000,
                    description: `todayUsage[${origin}] === ${EXPECTED_TOTAL_USAGE_BYTES} and badge === "770K"`,
                },
            );

            await page.locator("#btn-blob-download").click();
            await page.waitForFunction(
                () =>
                    (document.getElementById("usage-status")?.textContent ?? "").includes(
                        "Blob download 100000 triggered",
                    ),
                undefined,
                { timeout: 5_000 },
            );
            await Bun.sleep(1_000);
            const snap3 = await readFirefoxDbAndBadge(activeSession);
            if (snap3.todayUsage[origin] !== EXPECTED_TOTAL_USAGE_BYTES) {
                throw new Error(
                    `Expected ${EXPECTED_TOTAL_USAGE_BYTES} B after blob skip, got ${String(snap3.todayUsage[origin])}`,
                );
            }
            return `${EXPECTED_USAGE_BYTES.toLocaleString("en-US")} B + ${EXPECTED_DOWNLOAD_BYTES.toLocaleString("en-US")} B download recorded for ${origin} (blob skipped), badge "${snap1.badge}" -> "${snap2.badge}"`;
        });

        // 3. Realtime WebSocket + module blob Worker tracking in Firefox MAIN world
        await runStep("realtime-ws-and-worker", async () => {
            await clearFirefoxDbAndBadge(activeSession);
            const target = resolveFixtureTarget("fixture:realtime-call", serverPort);
            const origin = new URL(target.url).origin;
            await page.goto(target.url, { waitUntil: "domcontentloaded" });

            await page.locator("#btn-ws").click();
            await page.waitForFunction(
                (expected: number) =>
                    (document.getElementById("ws-status")?.textContent ?? "").includes(
                        `WebSocket ${expected} done`,
                    ),
                REALTIME_WS_EXPECTED_BYTES,
                { timeout: 10_000 },
            );

            await page.locator("#btn-module-worker").click();
            await page.waitForFunction(
                (expected: number) =>
                    (document.getElementById("worker-status")?.textContent ?? "").includes(
                        `Module worker ${expected} done`,
                    ),
                REALTIME_MODULE_WORKER_EXPECTED_BYTES,
                { timeout: 10_000 },
            );

            const expectedTotal =
                REALTIME_WS_EXPECTED_BYTES + REALTIME_MODULE_WORKER_EXPECTED_BYTES;
            const snap = await pollUntil(
                () => readFirefoxDbAndBadge(activeSession),
                (s) => s.todayUsage[origin] === expectedTotal,
                {
                    timeoutMs: 8_000,
                    description: `todayUsage[${origin}] === ${expectedTotal} after WS + module worker`,
                },
            );
            return `WS ${REALTIME_WS_EXPECTED_BYTES.toLocaleString("en-US")} B + module worker ${REALTIME_MODULE_WORKER_EXPECTED_BYTES.toLocaleString("en-US")} B recorded, badge "${snap.badge}"`;
        });

        // 4. YouTube VOD Shadow DOM toaster + .ytp-quality-menu injection
        await runStep("youtube-vod-content", async () => {
            const target = resolveFixtureTarget("fixture:youtube-vod", serverPort);
            await page.goto(target.url, { waitUntil: "load" });
            await page.waitForFunction(
                () => (document.querySelector("video")?.videoHeight ?? 0) > 0,
                undefined,
                { timeout: 10_000 },
            );
            await page.getByRole("button", { name: "Set video 2160p" }).click();

            const toastHost = page.locator("#TubeSize-Toast-Host");
            await toastHost.waitFor({ state: "visible", timeout: 10_000 });
            const toastText = (await toastHost.locator(".container").innerText()).trim();
            if (!/\b2160p\b/.test(toastText) || !/\b500\b/.test(toastText)) {
                throw new Error(`Unexpected Firefox toast content: ${toastText}`);
            }
            await toastHost.getByRole("button", { name: "OK", exact: true }).click();
            await toastHost.waitFor({ state: "hidden", timeout: 5_000 });

            await page.getByRole("button", { name: "Open Quality Menu" }).click();
            await page
                .locator(".ytp-quality-menu .tubesize-quality-menu-panel")
                .first()
                .waitFor({ state: "visible", timeout: 10_000 });
            const badges = await page
                .locator(".ytp-quality-menu .tubesize-quality-menu-panel")
                .allTextContents();
            if (!badges.some((b) => b.includes("100.92 MB"))) {
                throw new Error(
                    `Expected 100.92 MB badge in Firefox quality menu, got ${JSON.stringify(badges)}`,
                );
            }
            return `toaster triggered & dismissed, ${badges.length} quality menu badges injected (100.92 MB @ 1080p)`;
        });

        // 5. Extension UI pages (Dashboard + Popup) render cleanly via Firefox moz-extension://
        await runStep("firefox-ui-pages", async () => {
            const dashTabId = await activeSession.evalBg<number>(`(async () => {
                const tab = await browser.tabs.create({ url: browser.runtime.getURL("dashboard.html#/daily") });
                return tab.id;
            })()`);
            const dashText = await pollUntil(
                () =>
                    activeSession.evalInUrlTarget<string>(
                        "dashboard.html",
                        `(document.getElementById("root")?.innerText || "").replace(/\\s+/g, " ").trim()`,
                    ),
                (txt) => txt.includes("TODAY") && txt.includes("LIFETIME"),
                { timeoutMs: 8_000, description: "Firefox Dashboard overview settle" },
            );

            const popupTabId = await activeSession.evalBg<number>(`(async () => {
                const tab = await browser.tabs.create({ url: browser.runtime.getURL("popup.html#/") });
                return tab.id;
            })()`);
            const popupText = await pollUntil(
                () =>
                    activeSession.evalInUrlTarget<string>(
                        "popup.html",
                        `(document.getElementById("root")?.innerText || "").replace(/\\s+/g, " ").trim()`,
                    ),
                (txt) =>
                    txt.includes("TubeSize") &&
                    txt.includes("Settings") &&
                    txt.includes("Dashboard"),
                { timeoutMs: 8_000, description: "Firefox Popup shell settle" },
            );

            await activeSession.evalBg(`browser.tabs.remove([${dashTabId}, ${popupTabId}])`);
            return `Dashboard (${dashText.length} chars) and Popup (${popupText.length} chars) rendered cleanly`;
        });

        const passed = steps.every((s) => s.passed) && issues.length === 0;
        return {
            passed,
            extId: activeSession.extId,
            totalDurationMs: Math.round(performance.now() - suiteStartedAt),
            steps,
            issues,
        };
    } finally {
        await cleanup();
    }
}
