import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { type Frame, type Locator, type Page } from "@playwright/test";

import {
    createToolbarPopupController,
    launchExtension,
    MEDIA_CACHE_PREFIXES,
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
import { controlMedia, inspectFrames, resolveTargetFrame } from "./frameMedia";
import { createNetworkRecorder, filterNetworkEntries, summarizeNetwork } from "./networkRecorder";
import { measureDashboardPerf, measureMemoryPerf, measurePopupPerf } from "./perf";
import {
    DownloadRequestSchema,
    FillRequestSchema,
    GotoRequestSchema,
    LangSchema,
    type LocatorQuery,
    LocatorQuerySchema,
    MediaRequestSchema,
    NetworkRequestSchema,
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
    const root: Page | Frame =
        q.frame !== undefined ? resolveTargetFrame(page, q.frame).frame : page;
    const { exact, nth } = q;
    let base: Locator;
    if (q.selector) base = root.locator(q.selector);
    else if (q.role)
        base = root.getByRole(
            q.role as Parameters<Page["getByRole"]>[0],
            q.name !== undefined ? { name: q.name, exact } : undefined,
        );
    else if (q.label) base = root.getByLabel(q.label, { exact });
    else if (q.text) base = root.getByText(q.text, { exact });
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

        let platformRoutesInstalled = false;
        const browser = await launchExtension(ctl, extDir, launchTimeoutMs, {
            enableCdp: true,
            filterExternalPageIssues: true,
            isFixtureRouteActive: () => platformRoutesInstalled,
        });
        const { extId, issues, context, serviceWorker, cdpPort } = browser;
        const networkRecorder = createNetworkRecorder(context);
        ctl.registerCleanup(() => networkRecorder.detach());

        let mainPage: Page = browser.page;
        const popupController = cdpPort
            ? createToolbarPopupController({
                  getMainPage: () => mainPage,
                  serviceWorker,
                  cdpPort,
                  extId,
                  issues,
                  defaultTimeoutMs: 4000,
              })
            : null;
        let initialReady = false;
        let lastActivity = Date.now();
        let requestStop!: () => void;
        const stopped = new Promise<void>((resolveStop) => {
            requestStop = resolveStop;
        });

        const activePage = (): Page => popupController?.activePage ?? mainPage;

        const closePopup = async () => {
            await popupController?.close();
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
            } else if (popupController && !popupController.activePage) {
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
                            surface: popupController?.activePage ? "popup" : "tab",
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
                        if (!popupController)
                            throw new Error("CDP is required to open the extension popup.");
                        const opened = await popupController.open(4000);
                        const ready = await waitForSettle(opened.page, 6000);
                        return Response.json({
                            ok: true,
                            ready,
                            surface: "popup",
                            page: await readPageSummary(opened.page),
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
                            surface: popupController?.activePage ? "popup" : "tab",
                            page: await readPageSummary(page),
                            newIssues: issues.slice(before),
                        });
                    }
                    if (path === "/snapshot") {
                        const page = activePage();
                        const { selector, frame } = SnapshotRequestSchema.parse(body);
                        const resolvedFrame =
                            frame !== undefined ? resolveTargetFrame(page, frame) : null;
                        const root = resolvedFrame ? resolvedFrame.frame : page;
                        const target = selector
                            ? root.locator(selector).first()
                            : root.locator("body");
                        return Response.json({
                            ok: true,
                            surface: popupController?.activePage ? "popup" : "tab",
                            frameUrl: resolvedFrame?.frame.url(),
                            aria: await target.ariaSnapshot(),
                            page: await readPageSummary(page),
                            issues,
                        });
                    }
                    if (path === "/frames") {
                        const page = activePage();
                        const frames = await inspectFrames(page);
                        return Response.json({
                            ok: true,
                            surface: popupController?.activePage ? "popup" : "tab",
                            page: await readPageSummary(page),
                            frames,
                            issues,
                        });
                    }
                    if (path === "/media") {
                        const before = issues.length;
                        const page = activePage();
                        const mediaReq = MediaRequestSchema.parse(body);
                        const media = await controlMedia(page, mediaReq);
                        return Response.json({
                            ok: true,
                            ready: true,
                            surface: popupController?.activePage ? "popup" : "tab",
                            page: await readPageSummary(page),
                            media,
                            newIssues: issues.slice(before),
                        });
                    }
                    if (path === "/network") {
                        const page = activePage();
                        const networkReq = NetworkRequestSchema.parse(body);
                        if (networkReq.clear) {
                            networkRecorder.clear();
                        }
                        const db = await inspectDb(serviceWorker);
                        const recorded = networkRecorder.getEntries();
                        const summary = summarizeNetwork(recorded, db.totalBytes, db.todayUsage);
                        const filtered = filterNetworkEntries(recorded, networkReq);
                        return Response.json({
                            ok: true,
                            surface: popupController?.activePage ? "popup" : "tab",
                            page: await readPageSummary(page),
                            network: {
                                cleared: networkReq.clear,
                                totalMatched: filtered.totalMatched,
                                summary,
                                entries: filtered.entries,
                            },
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
                            surface: popupController?.activePage ? "popup" : "tab",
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
                            surface: popupController?.activePage ? "popup" : "tab",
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
                            surface: popupController?.activePage ? "popup" : "tab",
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
                            surface: popupController?.activePage ? "popup" : "tab",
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
                            surface: popupController?.activePage ? "popup" : "tab",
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
                            surface: popupController?.activePage ? "popup" : "tab",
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
                            surface: popupController?.activePage ? "popup" : "tab",
                            page: await readPageSummary(page),
                            newIssues: issues.slice(before),
                        });
                    }
                    if (path === "/screenshot") {
                        const page = activePage();
                        const query = ScreenshotRequestSchema.parse(body);
                        const dest = resolve(query.path);
                        mkdirSync(dirname(dest), { recursive: true });
                        let frameUrl: string | undefined;
                        if (hasLocatorArg(query)) {
                            if (query.frame !== undefined) {
                                frameUrl = resolveTargetFrame(page, query.frame).frame.url();
                            }
                            await locate(page, query).screenshot({ path: dest, timeout: 5000 });
                        } else if (query.frame !== undefined) {
                            const resolvedFrame = resolveTargetFrame(page, query.frame);
                            frameUrl = resolvedFrame.frame.url();
                            await resolvedFrame.frame
                                .locator("body")
                                .screenshot({ path: dest, timeout: 5000 });
                        } else {
                            await page.screenshot({ path: dest, fullPage: query.fullPage });
                        }
                        return Response.json({
                            ok: true,
                            path: dest,
                            frameUrl,
                            surface: popupController?.activePage ? "popup" : "tab",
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
                        networkRecorder.clear();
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
                            surface: popupController?.activePage ? "popup" : "tab",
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
                            surface: popupController?.activePage ? "popup" : "tab",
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
                            surface: popupController?.activePage ? "popup" : "tab",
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
        // about:blank has no UI to settle.
        initialReady = init.url === "about:blank" ? true : await waitForSettle(mainPage);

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
