import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { type BrowserContext, firefox, type Page } from "playwright-core";

import { DB_NAME, DB_STORE_NAMES } from "../../../src/lib/dbSchema";
import { getFreePort, type ManagedSessionContext, type RuntimeIssue } from "../browser";
import {
    type FirefoxAddonDescriptor,
    FirefoxRdpClient,
    type FirefoxTargetDescriptor,
    recordRdpResourceIssues,
} from "./rdp";

const FIREFOX_ADDON_ID = "tubesize@mohammedsayed.dev";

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

export interface FirefoxDbSnapshot {
    siteUsageDays: number;
    todayUsage: Record<string, number>;
    todayWatchHistory: Record<string, number>;
    badge: string;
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
            .toSorted((a, b) => Number(b.slice(8)) - Number(a.slice(8)));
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

export async function launchFirefoxExtension(
    ctl: ManagedSessionContext,
    extDir: string,
    timeoutMs = 30_000,
): Promise<FirefoxExtensionSession> {
    return await ctl.trackLaunch(launchFirefoxExtensionImpl(extDir, timeoutMs));
}

async function launchFirefoxExtensionImpl(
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
        // eslint-disable-next-line bun/no-literal-temp-dir -- short /tmp fallback avoids 108-byte Unix socket path limit
        process.platform !== "win32" && tmpdir().length > 40 && existsSync("/tmp")
            ? // eslint-disable-next-line bun/no-literal-temp-dir -- short /tmp fallback avoids 108-byte Unix socket path limit
              "/tmp"
            : tmpdir();
    const profileDir = mkdtempSync(join(safeTmp, "ts-verify-ff-"));
    let context: BrowserContext | null = null;
    let rdp: FirefoxRdpClient | null = null;
    let closed = false;
    const close = async () => {
        if (closed) return;
        closed = true;
        rdp?.close();
        if (context) {
            try {
                await context.close();
            } catch {
                // Context already closed.
            }
        }
        try {
            rmSync(profileDir, { recursive: true, force: true });
        } catch {
            // Best-effort profile cleanup.
        }
    };

    try {
        const downloadsDir = join(profileDir, "downloads");
        mkdirSync(downloadsDir, { recursive: true });
        const rdpPort = await getFreePort();

        const launchedContext = await firefox.launchPersistentContext(profileDir, {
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
        context = launchedContext;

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

        for (const p of launchedContext.pages()) attachFirefoxPageListeners(p, baseUrl, issues);
        launchedContext.on("page", (p) => attachFirefoxPageListeners(p, baseUrl, issues));
        const page = launchedContext.pages()[0] ?? (await launchedContext.newPage());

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
            context: launchedContext,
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

export async function readFirefoxDbAndBadge(
    session: FirefoxExtensionSession,
): Promise<FirefoxDbSnapshot> {
    return await session.evalBg<FirefoxDbSnapshot>(`(async () => {
        const today = new Intl.DateTimeFormat("en-CA").format(new Date());
        const badge = await browser.action.getBadgeText({});
        const db = await new Promise((res, rej) => {
            const r = indexedDB.open(${JSON.stringify(DB_NAME)});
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

export async function clearFirefoxDbAndBadge(session: FirefoxExtensionSession): Promise<void> {
    await session.evalBg(`(async () => {
        const db = await new Promise((res, rej) => {
            const r = indexedDB.open(${JSON.stringify(DB_NAME)});
            r.onsuccess = () => res(r.result);
            r.onerror = () => rej(r.error);
        });
        try {
            const stores = ${JSON.stringify(DB_STORE_NAMES)}.filter((s) =>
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
