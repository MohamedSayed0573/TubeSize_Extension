import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { type Locator, type Page } from "@playwright/test";

import {
    launchExtension,
    MEDIA_CACHE_PREFIXES,
    openToolbarPopup,
    readPageSummary,
    resolveTargetUrl,
    waitForSettle,
    withManagedSession,
} from "./browser";
import {
    FIXTURE_WEBSOCKET_HANDLER,
    handleUsageFixtureRequest,
    installPlatformRoutes,
    isFixtureTarget,
    resolveFixtureTarget,
    uninstallPlatformRoutes,
    upgradeFixtureWebSocket,
} from "./fixtures";
import { measureDashboardPerf, measureMemoryPerf, measurePopupPerf } from "./perf";
import {
    DownloadRequestSchema,
    FillRequestSchema,
    GotoRequestSchema,
    LangSchema,
    type LocatorQuery,
    LocatorQuerySchema,
    PerfDashboardRequestSchema,
    PerfPopupRequestSchema,
    PopupRequestSchema,
    PressRequestSchema,
    ScreenshotRequestSchema,
    SeedModeSchema,
    SeedRequestSchema,
    SessionStateSchema,
    SnapshotRequestSchema,
    UploadRequestSchema,
    WaitRequestSchema,
} from "./protocol";
import { applySeed, inspectDb, type SeedMode } from "./seed";

function locate(page: Page, q: LocatorQuery): Locator {
    const { exact, nth } = q;
    let base: Locator;
    if (q.selector) base = page.locator(q.selector);
    else if (q.role)
        base = page.getByRole(
            q.role as Parameters<Page["getByRole"]>[0],
            q.name !== undefined ? { name: q.name, exact } : undefined,
        );
    else if (q.label) base = page.getByLabel(q.label, { exact });
    else if (q.text) base = page.getByText(q.text, { exact });
    else throw new Error("Specify --role [--name], --label, --text, or --selector.");
    return base.nth(nth);
}

function hasLocatorArg(q: LocatorQuery): boolean {
    return Boolean(q.selector || q.role || q.label || q.text);
}

async function main() {
    const { values } = parseArgs({
        args: process.argv.slice(2),
        strict: true,
        options: {
            "ext-dir": { type: "string" },
            "state-file": { type: "string" },
            seed: { type: "string", default: "full" },
            lang: { type: "string", default: "en" },
            target: { type: "string", default: "daily" },
            "prev-version": { type: "string" },
            timeout: { type: "string" },
        },
    });

    const extDir = values["ext-dir"];
    const stateFile = values["state-file"];
    if (!extDir || !stateFile) throw new Error("Missing --ext-dir or --state-file.");

    const seed: SeedMode = SeedModeSchema.catch("full").parse(values.seed);
    const lang = LangSchema.catch("en").parse(values.lang);
    const prevVersion = values["prev-version"];
    const parsedTimeout = values.timeout ? Number(values.timeout) : NaN;
    const launchTimeoutMs =
        Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 30_000;
    await withManagedSession(async (ctl) => {
        ctl.registerCleanup(() => {
            try {
                if (existsSync(stateFile)) {
                    const owner = SessionStateSchema.safeParse(
                        JSON.parse(readFileSync(stateFile, "utf8")),
                    );
                    if (owner.success && owner.data.pid === process.pid) {
                        rmSync(stateFile, { force: true });
                    }
                }
            } catch {
                // Best-effort state file cleanup.
            }
        });

        const browser = await launchExtension(ctl, extDir, launchTimeoutMs, {
            enableCdp: true,
        });
        const { extId, issues, context, serviceWorker, cdpPort } = browser;

        let mainPage: Page = browser.page;
        let popupState: { page: Page; close: () => Promise<void> } | null = null;
        let platformRoutesInstalled = false;
        let initialReady = false;
        let lastActivity = Date.now();
        let requestStop!: () => void;
        const stopped = new Promise<void>((resolveStop) => {
            requestStop = resolveStop;
        });

        const activePage = (): Page =>
            popupState && !popupState.page.isClosed() ? popupState.page : mainPage;

        const closePopup = async () => {
            if (!popupState) return;
            const current = popupState;
            popupState = null;
            await current.close();
        };

        const ensurePlatformRoutes = async () => {
            if (platformRoutesInstalled) return;
            platformRoutesInstalled = true;
            await installPlatformRoutes(context);
        };

        const disablePlatformRoutes = async () => {
            if (!platformRoutesInstalled) return;
            platformRoutesInstalled = false;
            await uninstallPlatformRoutes(context);
        };

        const resolveTarget = async (raw: string, serverPort: number) => {
            if (isFixtureTarget(raw)) {
                if (raw !== "fixture:usage-site" && raw !== "fixture:realtime-call") {
                    await ensurePlatformRoutes();
                }
                return resolveFixtureTarget(raw, serverPort);
            }
            const resolved = resolveTargetUrl(extId, raw);
            if (/^https?:\/\//.test(resolved.url)) {
                await disablePlatformRoutes();
            }
            return resolved;
        };

        const withNewTab = async (action: () => Promise<unknown>, settleMs: number) => {
            const known = new Set(context.pages());
            await action();
            await mainPage.waitForTimeout(200);
            const opened = context.pages().filter((p) => !known.has(p) && !p.isClosed());
            if (opened.length > 0) {
                await closePopup();
                mainPage = opened.at(-1)!;
                await mainPage.waitForLoadState("domcontentloaded").catch(() => {});
                await mainPage.bringToFront().catch(() => {});
            } else if (popupState?.page.isClosed()) {
                await closePopup();
            }
            return await waitForSettle(activePage(), settleMs);
        };

        let serverPort = 0;

        const server = Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            websocket: FIXTURE_WEBSOCKET_HANDLER,
            async fetch(req, srv) {
                if (upgradeFixtureWebSocket(req, srv)) return undefined;
                const fixtureRes = handleUsageFixtureRequest(req);
                if (fixtureRes) return fixtureRes;

                lastActivity = Date.now();
                const path = new URL(req.url).pathname;
                const body =
                    req.method === "POST"
                        ? ((await req.json().catch(() => ({}))) as Record<string, unknown>)
                        : {};

                try {
                    if (path === "/health") {
                        const page = activePage();
                        return Response.json({
                            ok: true,
                            pid: process.pid,
                            extId,
                            surface: popupState ? "popup" : "tab",
                            issueCount: issues.length,
                            ready: initialReady,
                            page: await readPageSummary(page),
                        });
                    }
                    if (path === "/stop") {
                        setTimeout(requestStop, 40);
                        return Response.json({ ok: true });
                    }
                    if (path === "/goto") {
                        const before = issues.length;
                        const { target } = GotoRequestSchema.parse(body);
                        await closePopup();
                        const next = await resolveTarget(target, serverPort);
                        if (next.viewport) await mainPage.setViewportSize(next.viewport);
                        await mainPage.goto(next.url, { waitUntil: "domcontentloaded" });
                        const ready = await waitForSettle(mainPage);
                        return Response.json({
                            ok: true,
                            ready,
                            surface: "tab",
                            page: await readPageSummary(mainPage),
                            newIssues: issues.slice(before),
                        });
                    }
                    if (path === "/popup") {
                        const { action } = PopupRequestSchema.parse(body);
                        if (action === "close") {
                            await closePopup();
                            return Response.json({
                                ok: true,
                                ready: true,
                                surface: "tab",
                                page: await readPageSummary(mainPage),
                                newIssues: [],
                            });
                        }

                        const before = issues.length;
                        await closePopup();
                        if (!cdpPort)
                            throw new Error("CDP is required to open the extension popup.");
                        const opened = await openToolbarPopup({
                            mainPage,
                            serviceWorker,
                            cdpPort,
                            extId,
                            issues,
                            timeoutMs: 4000,
                        });
                        popupState = {
                            page: opened.popupPage,
                            close: opened.close,
                        };
                        const ready = await waitForSettle(opened.popupPage, 6000);
                        return Response.json({
                            ok: true,
                            ready,
                            surface: "popup",
                            page: await readPageSummary(opened.popupPage),
                            newIssues: issues.slice(before),
                        });
                    }
                    if (path === "/reload") {
                        const before = issues.length;
                        const page = activePage();
                        await page.reload({ waitUntil: "domcontentloaded" });
                        const ready = await waitForSettle(page);
                        return Response.json({
                            ok: true,
                            ready,
                            surface: popupState ? "popup" : "tab",
                            page: await readPageSummary(page),
                            newIssues: issues.slice(before),
                        });
                    }
                    if (path === "/snapshot") {
                        const page = activePage();
                        const { selector } = SnapshotRequestSchema.parse(body);
                        const target = selector
                            ? page.locator(selector).first()
                            : page.locator("body");
                        return Response.json({
                            ok: true,
                            surface: popupState ? "popup" : "tab",
                            aria: await target.ariaSnapshot(),
                            page: await readPageSummary(page),
                            issues,
                        });
                    }
                    if (path === "/click") {
                        const before = issues.length;
                        const page = activePage();
                        const query = LocatorQuerySchema.parse(body);
                        const ready = await withNewTab(
                            () => locate(page, query).click({ timeout: 5000 }),
                            3000,
                        );
                        return Response.json({
                            ok: true,
                            ready,
                            surface: popupState ? "popup" : "tab",
                            page: await readPageSummary(activePage()),
                            newIssues: issues.slice(before),
                        });
                    }
                    if (path === "/hover") {
                        const before = issues.length;
                        const page = activePage();
                        const query = LocatorQuerySchema.parse(body);
                        await locate(page, query).hover({ timeout: 5000 });
                        await page.waitForTimeout(350);
                        const ready = await waitForSettle(page, 2000);
                        return Response.json({
                            ok: true,
                            ready,
                            surface: popupState ? "popup" : "tab",
                            page: await readPageSummary(page),
                            newIssues: issues.slice(before),
                        });
                    }
                    if (path === "/fill") {
                        const before = issues.length;
                        const page = activePage();
                        const query = FillRequestSchema.parse(body);
                        await locate(page, query).fill(query.value, {
                            timeout: 5000,
                        });
                        const ready = await waitForSettle(page, 2000);
                        return Response.json({
                            ok: true,
                            ready,
                            surface: popupState ? "popup" : "tab",
                            page: await readPageSummary(page),
                            newIssues: issues.slice(before),
                        });
                    }
                    if (path === "/press") {
                        const before = issues.length;
                        const page = activePage();
                        const { key, repeat } = PressRequestSchema.parse(body);
                        const ready = await withNewTab(async () => {
                            for (let i = 0; i < repeat; i++) await page.keyboard.press(key);
                        }, 2000);
                        return Response.json({
                            ok: true,
                            ready,
                            surface: popupState ? "popup" : "tab",
                            page: await readPageSummary(activePage()),
                            newIssues: issues.slice(before),
                        });
                    }
                    if (path === "/wait") {
                        const before = issues.length;
                        const page = activePage();
                        const query = WaitRequestSchema.parse(body);
                        const ms = query.ms ? Math.min(query.ms, 15_000) : 0;
                        if (ms > 0) await Bun.sleep(ms);
                        if (hasLocatorArg(query)) {
                            await locate(page, query).waitFor({
                                state: query.gone ? "hidden" : "visible",
                                timeout: query.timeoutMs,
                            });
                        }
                        const ready = await waitForSettle(page, 2000);
                        return Response.json({
                            ok: true,
                            ready,
                            surface: popupState ? "popup" : "tab",
                            page: await readPageSummary(page),
                            newIssues: issues.slice(before),
                        });
                    }
                    if (path === "/upload") {
                        const before = issues.length;
                        const page = activePage();
                        const query = UploadRequestSchema.parse(body);
                        const filePath = resolve(query.file);
                        if (!existsSync(filePath)) throw new Error(`File not found: ${filePath}`);
                        const [chooser] = await Promise.all([
                            page.waitForEvent("filechooser", { timeout: 5000 }),
                            locate(page, query).click({ timeout: 5000 }),
                        ]);
                        await chooser.setFiles(filePath);
                        await page.waitForTimeout(250);
                        const ready = await waitForSettle(page, 3000);
                        return Response.json({
                            ok: true,
                            ready,
                            file: filePath,
                            surface: popupState ? "popup" : "tab",
                            page: await readPageSummary(page),
                            newIssues: issues.slice(before),
                        });
                    }
                    if (path === "/download") {
                        const before = issues.length;
                        const page = activePage();
                        const query = DownloadRequestSchema.parse(body);
                        const [dl] = await Promise.all([
                            page.waitForEvent("download", { timeout: 5000 }),
                            locate(page, query).click({ timeout: 5000 }),
                        ]);
                        const suggestedFilename = dl.suggestedFilename();
                        const dest = query.path
                            ? resolve(query.path)
                            : join(resolve(query.outDir), suggestedFilename);
                        mkdirSync(dirname(dest), { recursive: true });
                        await dl.saveAs(dest);
                        const bytes = statSync(dest).size;
                        const ready = await waitForSettle(page, 2000);
                        return Response.json({
                            ok: true,
                            ready,
                            path: dest,
                            suggestedFilename,
                            bytes,
                            surface: popupState ? "popup" : "tab",
                            page: await readPageSummary(page),
                            newIssues: issues.slice(before),
                        });
                    }
                    if (path === "/screenshot") {
                        const page = activePage();
                        const { path: targetPath } = ScreenshotRequestSchema.parse(body);
                        const dest = resolve(targetPath);
                        mkdirSync(dirname(dest), { recursive: true });
                        await page.screenshot({ path: dest });
                        return Response.json({
                            ok: true,
                            path: dest,
                            surface: popupState ? "popup" : "tab",
                            page: await readPageSummary(page),
                        });
                    }
                    if (path === "/seed") {
                        const { mode, lang: nextLang } = SeedRequestSchema.parse(body);
                        if (nextLang) {
                            await serviceWorker.evaluate(
                                async (l: string) => await chrome.storage.sync.set({ language: l }),
                                nextLang,
                            );
                        }
                        const db = await applySeed(serviceWorker, mode);
                        const before = issues.length;
                        const page = activePage();
                        if (page.url().startsWith(`chrome-extension://${extId}/`)) {
                            await page.reload({ waitUntil: "domcontentloaded" });
                        }
                        const ready = await waitForSettle(page);
                        return Response.json({
                            ok: true,
                            ready,
                            newIssues: issues.slice(before),
                            db,
                            surface: popupState ? "popup" : "tab",
                            page: await readPageSummary(page),
                        });
                    }
                    if (path === "/perf/popup") {
                        const before = issues.length;
                        await closePopup();
                        const {
                            target: rawTarget,
                            runs,
                            cached,
                        } = PerfPopupRequestSchema.parse(body);
                        const resolved = await resolveTarget(rawTarget, serverPort);
                        const report = await measurePopupPerf({
                            target: rawTarget,
                            url: resolved.url,
                            viewport: resolved.viewport,
                            cached,
                            runs,
                            mainPage,
                            serviceWorker,
                            cdpPort,
                            extId,
                            issues,
                        });
                        return Response.json({
                            ok: true,
                            report,
                            newIssues: issues.slice(before),
                        });
                    }
                    if (path === "/perf/dashboard") {
                        const before = issues.length;
                        await closePopup();
                        const {
                            target: rawTarget,
                            runs,
                            seed: nextSeed,
                        } = PerfDashboardRequestSchema.parse(body);
                        const seedMode: SeedMode | null = nextSeed ?? null;
                        if (seedMode) await applySeed(serviceWorker, seedMode);
                        const resolved = await resolveTarget(rawTarget, serverPort);
                        const report = await measureDashboardPerf({
                            target: rawTarget,
                            url: resolved.url,
                            viewport: resolved.viewport,
                            seed: seedMode,
                            runs,
                            mainPage,
                            serviceWorker,
                        });
                        return Response.json({
                            ok: true,
                            report,
                            newIssues: issues.slice(before),
                        });
                    }
                    if (path === "/perf/memory") {
                        const before = issues.length;
                        const report = await measureMemoryPerf({
                            activePage: activePage(),
                            surface: popupState ? "popup" : "tab",
                            serviceWorker,
                            cdpPort,
                            extId,
                            profileDir: browser.profileDir,
                        });
                        return Response.json({
                            ok: true,
                            report,
                            newIssues: issues.slice(before),
                        });
                    }
                    if (path === "/state") {
                        const page = activePage();
                        const [db, storageSync, storageLocal, badge] = await Promise.all([
                            inspectDb(serviceWorker),
                            serviceWorker.evaluate(async () => await chrome.storage.sync.get(null)),
                            serviceWorker.evaluate(async (prefixes: readonly string[]) => {
                                const all = await chrome.storage.local.get(null);
                                const mediaCacheKeys = Object.keys(all)
                                    .filter((key) =>
                                        prefixes.some((prefix) => key.startsWith(prefix)),
                                    )
                                    .toSorted();
                                return {
                                    lastSeenVersion: all.lastSeenVersion ?? null,
                                    codecSupport: all.codecSupport ?? null,
                                    mediaCacheKeys,
                                };
                            }, MEDIA_CACHE_PREFIXES),
                            serviceWorker.evaluate(async () => ({
                                text: await chrome.action.getBadgeText({}),
                                color: await chrome.action.getBadgeBackgroundColor({}),
                            })),
                        ]);
                        return Response.json({
                            ok: true,
                            surface: popupState ? "popup" : "tab",
                            page: await readPageSummary(page),
                            db,
                            storageSync,
                            storageLocal,
                            badge,
                            issues,
                        });
                    }
                    return Response.json(
                        { ok: false, error: `Unknown endpoint ${path}` },
                        { status: 404 },
                    );
                } catch (err) {
                    return Response.json(
                        {
                            ok: false,
                            error: err instanceof Error ? err.message : String(err),
                            issues,
                        },
                        { status: 500 },
                    );
                }
            },
        });

        ctl.registerCleanup(async () => {
            try {
                await server.stop(true);
            } catch {
                // Server already stopped.
            }
        });
        ctl.registerCleanup(closePopup);

        serverPort = server.port ?? 0;
        if (!serverPort) {
            throw new Error("Verify server failed to bind a local port.");
        }

        const idleTimer = setInterval(() => {
            if (Date.now() - lastActivity > 20 * 60_000) requestStop();
        }, 30_000);
        ctl.registerCleanup(() => clearInterval(idleTimer));

        await serviceWorker.evaluate(
            async (opts: { lang: string; prevVersion?: string }) => {
                await chrome.storage.sync.set({ language: opts.lang });
                if (opts.prevVersion !== undefined) {
                    await chrome.storage.local.set({ lastSeenVersion: opts.prevVersion });
                }
            },
            { lang, prevVersion },
        );
        await applySeed(serviceWorker, seed);

        const init = await resolveTarget(values.target, serverPort);
        if (init.viewport) await mainPage.setViewportSize(init.viewport);
        if (init.url !== mainPage.url())
            await mainPage.goto(init.url, { waitUntil: "domcontentloaded" });
        else await mainPage.reload({ waitUntil: "domcontentloaded" });
        initialReady = await waitForSettle(mainPage);

        mkdirSync(dirname(stateFile), { recursive: true });
        writeFileSync(
            stateFile,
            JSON.stringify({
                port: server.port,
                pid: process.pid,
                extId,
                profileDir: browser.profileDir,
            }),
        );

        await stopped;
    });
}

main().catch((err) => {
    process.stderr.write(
        `verify server fatal: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
});
