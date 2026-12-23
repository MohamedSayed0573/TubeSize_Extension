import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { type Page, type Worker } from "@playwright/test";

import CONFIG from "../../src/shared/utils/constants";
import {
    clearMediaCacheKeys,
    createToolbarPopupController,
    readMediaCacheKeys,
    type RuntimeIssue,
    waitForSettle,
} from "./browser";
import { inspectDb } from "./seed";

interface MetricSummary {
    runs: number;
    min: number;
    median: number;
    p95: number;
    max: number;
    mean: number;
}

/**
 * Main-thread CPU time for one page load, from CDP `Performance.getMetrics`. `taskMs` is all
 * main-thread task time; `otherMs` is what script, layout and style recalculation don't cover
 * (parsing, paint, GC, idle-time tasks, …).
 */
export interface CpuBreakdown {
    taskMs: number;
    scriptMs: number;
    layoutMs: number;
    recalcStyleMs: number;
    otherMs: number;
}

/** First run (cold: includes one-off startup costs) reported apart from the rest (warm). */
export interface ColdWarmSummary {
    coldMs: number;
    warm: MetricSummary | null;
}

interface BundleFileEntry {
    path: string;
    bytes: number;
}

interface BundleBuildReport {
    dir: string;
    totalBytes: number;
    fileCount: number;
    categories: Record<string, number>;
    largestFiles: BundleFileEntry[];
    fileBytes: Record<string, number>;
    manifestContentScripts: string[] | null;
    reactCompilerChunkCount: number;
}

export interface BundlePerfReport {
    chrome: BundleBuildReport | null;
    firefox: BundleBuildReport | null;
}

interface PopupPerfSample {
    run: number;
    openToTargetMs: number;
    openToSettledMs: number;
    popupNavToSettledMs: number;
    domContentLoadedMs: number | null;
    fcpMs: number | null;
    formatRowsTextLength: number;
}

export interface PopupPerfReport {
    target: string;
    url: string;
    cached: boolean;
    runs: number;
    samples: PopupPerfSample[];
    summary: {
        openToSettledMs: ColdWarmSummary;
        popupNavToSettledMs: ColdWarmSummary;
        domContentLoadedMs: ColdWarmSummary | null;
        fcpMs: ColdWarmSummary | null;
    };
    popupHeapUsedBytes: number | null;
    popupDomNodes: number | null;
    mediaCacheKeysAfter: string[];
}

interface DashboardPerfSample {
    run: number;
    wallToDataReadyMs: number;
    navToDataReadyMs: number;
    domContentLoadedMs: number | null;
    fcpMs: number | null;
}

export interface DashboardPerfReport {
    target: string;
    url: string;
    seed: string | null;
    runs: number;
    dbDays: number;
    dbVideos: number;
    samples: DashboardPerfSample[];
    summary: {
        wallToDataReadyMs: ColdWarmSummary;
        navToDataReadyMs: ColdWarmSummary;
        domContentLoadedMs: ColdWarmSummary | null;
        fcpMs: ColdWarmSummary | null;
    };
    pageHeapUsedBytes: number | null;
    pageDomNodes: number | null;
    pageEventListeners: number | null;
    /** CPU for the last run, from navigation start until data was ready. */
    pageCpu: CpuBreakdown | null;
}

export interface MemoryPerfReport {
    serviceWorker: {
        usedHeapBytes: number;
        totalHeapBytes: number;
        embedderHeapUsedBytes: number;
    } | null;
    activePage: {
        url: string;
        surface: "popup" | "tab";
        usedHeapBytes: number | null;
        totalHeapBytes: number | null;
        domNodes: number | null;
        jsEventListeners: number | null;
    };
    storage: {
        localBytes: number;
        syncBytes: number;
    };
    indexedDb: {
        siteUsageDays: number;
        watchHistoryDays: number;
        videoMetaCount: number;
        totalBytes: number;
    };
    chromiumProcesses: {
        totalRssBytes: number;
        processCount: number;
        byType: Record<string, { count: number; rssBytes: number }>;
    } | null;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

function summarizeNumbers(raw: number[]): MetricSummary {
    const sorted = [...raw].toSorted((a, b) => a - b);
    const n = sorted.length;
    if (n === 0) return { runs: 0, min: 0, median: 0, p95: 0, max: 0, mean: 0 };
    const mid = Math.floor(n / 2);
    const median = n % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
    const p95Idx = Math.min(n - 1, Math.ceil(n * 0.95) - 1);
    const mean = sorted.reduce((acc, v) => acc + v, 0) / n;
    return {
        runs: n,
        min: round1(sorted[0]!),
        median: round1(median),
        p95: round1(sorted[p95Idx]!),
        max: round1(sorted.at(-1)!),
        mean: round1(mean),
    };
}

/** Splits run-ordered samples into the first (cold) run and a summary of the rest (warm). */
export function summarizeColdWarm(raw: number[]): ColdWarmSummary {
    if (raw.length === 0) return { coldMs: 0, warm: null };
    const [cold, ...warm] = raw;
    return { coldMs: round1(cold!), warm: warm.length > 0 ? summarizeNumbers(warm) : null };
}

function summarizeColdWarmOptional(raw: Array<number | null>): ColdWarmSummary | null {
    if (raw.some((v) => typeof v !== "number" || !Number.isFinite(v))) return null;
    return summarizeColdWarm(raw as number[]);
}

function categorizeBundleFile(relPath: string): string {
    if (relPath === "background.js" || relPath.startsWith("background")) return "background";
    if (relPath.startsWith("content-scripts/")) return "contentScripts";
    if (relPath.startsWith("chunks/")) return "chunks";
    if (relPath.startsWith("assets/")) return "assets";
    if (relPath.endsWith(".html")) return "html";
    if (relPath.startsWith("_locales/")) return "locales";
    if (relPath.startsWith("icons/") || relPath.endsWith(".svg") || relPath.endsWith(".png")) {
        return "iconsAndImages";
    }
    return "other";
}

function readManifestContentScripts(buildDir: string): string[] | null {
    const manifestPath = join(buildDir, "manifest.json");
    if (!existsSync(manifestPath)) return null;
    try {
        const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as {
            content_scripts?: unknown;
        };
        if (!Array.isArray(parsed.content_scripts) || parsed.content_scripts.length === 0) {
            return null;
        }
        const assets = new Set<string>();
        for (const entry of parsed.content_scripts) {
            if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
            const record = entry as { js?: unknown; css?: unknown };
            let entryAssetCount = 0;
            for (const list of [record.js, record.css]) {
                if (list === undefined) continue;
                if (!Array.isArray(list)) return null;
                for (const item of list) {
                    if (typeof item !== "string" || item.trim().length === 0) return null;
                    assets.add(item.replaceAll("\\", "/").replace(/^\.?\//, ""));
                    entryAssetCount += 1;
                }
            }
            if (entryAssetCount === 0) return null;
        }
        return [...assets].toSorted((a, b) => a.localeCompare(b));
    } catch {
        return null;
    }
}

const REACT_COMPILER_SENTINEL_RE = /[=!]==\s*Symbol\.for\(["'`]react\.memo_cache_sentinel["'`]\)/;

function countReactCompilerChunks(buildDir: string, files: BundleFileEntry[]): number {
    let count = 0;
    for (const file of files) {
        if (!file.path.startsWith("chunks/") || !file.path.endsWith(".js")) continue;
        const source = readFileSync(join(buildDir, file.path), "utf8");
        if (REACT_COMPILER_SENTINEL_RE.test(source)) count += 1;
    }
    return count;
}

function scanBuildDir(rootDir: string, buildDir: string): BundleBuildReport | null {
    if (!existsSync(buildDir)) return null;
    const files: BundleFileEntry[] = [];
    const stack = [buildDir];
    while (stack.length > 0) {
        const cur = stack.pop()!;
        const st = statSync(cur);
        if (st.isDirectory()) {
            for (const entry of readdirSync(cur)) stack.push(join(cur, entry));
        } else {
            files.push({
                path: relative(buildDir, cur).replaceAll("\\", "/"),
                bytes: st.size,
            });
        }
    }
    const categories: Record<string, number> = {};
    let totalBytes = 0;
    for (const f of files) {
        totalBytes += f.bytes;
        const cat = categorizeBundleFile(f.path);
        categories[cat] = (categories[cat] ?? 0) + f.bytes;
    }
    const largestFiles = [...files].toSorted((a, b) => b.bytes - a.bytes).slice(0, 8);
    const fileBytes: Record<string, number> = {};
    for (const f of [...files].toSorted((a, b) => a.path.localeCompare(b.path))) {
        fileBytes[f.path] = f.bytes;
    }
    return {
        dir: relative(rootDir, buildDir).replaceAll("\\", "/"),
        totalBytes,
        fileCount: files.length,
        categories,
        largestFiles,
        fileBytes,
        manifestContentScripts: readManifestContentScripts(buildDir),
        reactCompilerChunkCount: countReactCompilerChunks(buildDir, files),
    };
}

export function measureBundle(rootDir: string): BundlePerfReport {
    return {
        chrome: scanBuildDir(rootDir, resolve(rootDir, ".output", "chrome-mv3")),
        firefox: scanBuildDir(rootDir, resolve(rootDir, ".output", "firefox-mv3")),
    };
}

async function queryServiceWorkerHeap(
    cdpPort: number | undefined,
    extId: string,
): Promise<MemoryPerfReport["serviceWorker"]> {
    if (!cdpPort) return null;
    try {
        const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`, {
            signal: AbortSignal.timeout(3000),
        });
        if (!res.ok) return null;
        const targets = (await res.json()) as Array<{
            type?: string;
            url?: string;
            webSocketDebuggerUrl?: string;
        }>;
        const sw = targets.find(
            (t) => t.url === `chrome-extension://${extId}/background.js` && t.webSocketDebuggerUrl,
        );
        if (!sw?.webSocketDebuggerUrl) return null;

        return await new Promise((resolvePromise) => {
            const ws = new WebSocket(sw.webSocketDebuggerUrl!);
            const timer = setTimeout(() => {
                try {
                    ws.close();
                } catch {
                    // Socket already closed.
                }
                resolvePromise(null);
            }, 3000);
            ws.addEventListener("open", () => {
                // Collect garbage (id 0) and only read the heap (id 1) once that has finished.
                ws.send(JSON.stringify({ id: 0, method: "HeapProfiler.collectGarbage" }));
            });
            ws.addEventListener("message", (ev) => {
                try {
                    const msg = JSON.parse(String(ev.data)) as {
                        id?: number;
                        result?: {
                            usedSize?: number;
                            totalSize?: number;
                            embedderHeapUsedSize?: number;
                        };
                    };
                    if (msg.id === 0) {
                        ws.send(JSON.stringify({ id: 1, method: "Runtime.getHeapUsage" }));
                        return;
                    }
                    if (msg.id !== 1) return;
                    clearTimeout(timer);
                    ws.close();
                    resolvePromise({
                        usedHeapBytes: msg.result?.usedSize ?? 0,
                        totalHeapBytes: msg.result?.totalSize ?? 0,
                        embedderHeapUsedBytes: msg.result?.embedderHeapUsedSize ?? 0,
                    });
                } catch {
                    clearTimeout(timer);
                    ws.close();
                    resolvePromise(null);
                }
            });
            ws.addEventListener("error", () => {
                clearTimeout(timer);
                resolvePromise(null);
            });
        });
    } catch {
        return null;
    }
}

type CdpSession = Awaited<ReturnType<ReturnType<Page["context"]>["newCDPSession"]>>;

interface CpuTotals {
    taskMs: number;
    scriptMs: number;
    layoutMs: number;
    recalcStyleMs: number;
}

/** Cumulative main-thread CPU totals for the page's renderer (CDP reports seconds). */
async function readCpuTotals(cdp: CdpSession): Promise<CpuTotals> {
    const { metrics } = await cdp.send("Performance.getMetrics");
    const ms = (name: string) => (metrics.find((m) => m.name === name)?.value ?? 0) * 1000;
    return {
        taskMs: ms("TaskDuration"),
        scriptMs: ms("ScriptDuration"),
        layoutMs: ms("LayoutDuration"),
        recalcStyleMs: ms("RecalcStyleDuration"),
    };
}

/**
 * CPU spent between two readings. A cross-process navigation restarts the counters, so when
 * any `after` counter is lower than in `before` the `after` totals alone are the load's CPU.
 */
export function cpuBetween(before: CpuTotals | null, after: CpuTotals): CpuBreakdown {
    const reset =
        before !== null &&
        (Object.keys(after) as (keyof CpuTotals)[]).some((key) => after[key] < before[key]);
    const base = before === null || reset ? null : before;
    const d = (key: keyof CpuTotals) => Math.max(0, after[key] - (base?.[key] ?? 0));
    const taskMs = d("taskMs");
    const scriptMs = d("scriptMs");
    const layoutMs = d("layoutMs");
    const recalcStyleMs = d("recalcStyleMs");
    return {
        taskMs: round1(taskMs),
        scriptMs: round1(scriptMs),
        layoutMs: round1(layoutMs),
        recalcStyleMs: round1(recalcStyleMs),
        otherMs: round1(Math.max(0, taskMs - scriptMs - layoutMs - recalcStyleMs)),
    };
}

interface PageCdpMetrics {
    usedHeapBytes: number | null;
    totalHeapBytes: number | null;
    domNodes: number | null;
    jsEventListeners: number | null;
}

interface CpuWindow {
    cdp: CdpSession;
    before: CpuTotals;
}

/** Opens a CDP session and takes the starting CPU reading, or returns null if CDP fails. */
async function startCpuWindow(page: Page): Promise<CpuWindow | null> {
    let cdp: CdpSession | null = null;
    try {
        cdp = await page.context().newCDPSession(page);
        await cdp.send("Performance.enable");
        return { cdp, before: await readCpuTotals(cdp) };
    } catch {
        await cdp?.detach().catch(() => {});
        return null;
    }
}

async function endCpuWindow(window: CpuWindow): Promise<CpuBreakdown | null> {
    try {
        return cpuBetween(window.before, await readCpuTotals(window.cdp));
    } catch {
        return null;
    }
}

/** Reads heap/DOM metrics, reusing `opts.cdp` when the caller already has a session. */
async function readPageCdpMetrics(
    page: Page,
    opts: { cdp?: CdpSession } = {},
): Promise<PageCdpMetrics> {
    try {
        const cdp = opts.cdp ?? (await page.context().newCDPSession(page));
        try {
            await cdp.send("Performance.enable");
            // Collect garbage first so heap readings exclude memory that is merely unreclaimed.
            await cdp.send("HeapProfiler.collectGarbage");
            const { metrics } = await cdp.send("Performance.getMetrics");
            const map = new Map(metrics.map((m) => [m.name, m.value]));
            return {
                usedHeapBytes: map.get("JSHeapUsedSize") ?? null,
                totalHeapBytes: map.get("JSHeapTotalSize") ?? null,
                domNodes: map.get("Nodes") ?? null,
                jsEventListeners: map.get("JSEventListeners") ?? null,
            };
        } finally {
            if (!opts.cdp) await cdp.detach().catch(() => {});
        }
    } catch {
        return {
            usedHeapBytes: null,
            totalHeapBytes: null,
            domNodes: null,
            jsEventListeners: null,
        };
    }
}

function readProcessRss(profileDir: string, extId: string): MemoryPerfReport["chromiumProcesses"] {
    if (process.platform !== "linux" || !existsSync("/proc")) return null;
    const byType: Record<string, { count: number; rssBytes: number }> = {};
    let totalRssBytes = 0;
    let processCount = 0;

    for (const entry of readdirSync("/proc")) {
        if (!/^\d+$/.test(entry)) continue;
        try {
            const cmd = readFileSync(`/proc/${entry}/cmdline`, "utf8").replaceAll("\0", " ");
            if (!cmd.includes(profileDir) && !cmd.includes(extId)) continue;
            const status = readFileSync(`/proc/${entry}/status`, "utf8");
            const rssMatch = status.match(/VmRSS:\s+(\d+)\s+kB/);
            const rssBytes = rssMatch ? Number(rssMatch[1]) * 1024 : 0;
            const typeMatch = cmd.match(/--type=([^\s]+)/);
            const procType = typeMatch?.[1] ?? "browser";
            const bucket = byType[procType] ?? { count: 0, rssBytes: 0 };
            bucket.count += 1;
            bucket.rssBytes += rssBytes;
            byType[procType] = bucket;
            totalRssBytes += rssBytes;
            processCount += 1;
        } catch {
            // Process exited while scanning /proc.
        }
    }

    return processCount > 0 ? { totalRssBytes, processCount, byType } : null;
}

export async function measureMemoryPerf(opts: {
    activePage: Page;
    surface: "popup" | "tab";
    serviceWorker: Worker;
    cdpPort?: number;
    extId: string;
    profileDir: string;
}): Promise<MemoryPerfReport> {
    const [serviceWorkerHeap, pageMetrics, storage, db] = await Promise.all([
        queryServiceWorkerHeap(opts.cdpPort, opts.extId),
        readPageCdpMetrics(opts.activePage),
        opts.serviceWorker.evaluate(async () => ({
            localBytes: await chrome.storage.local.getBytesInUse(null),
            syncBytes: await chrome.storage.sync.getBytesInUse(null),
        })),
        inspectDb(opts.serviceWorker),
    ]);

    return {
        serviceWorker: serviceWorkerHeap,
        activePage: {
            url: opts.activePage.url(),
            surface: opts.surface,
            usedHeapBytes: pageMetrics.usedHeapBytes,
            totalHeapBytes: pageMetrics.totalHeapBytes,
            domNodes: pageMetrics.domNodes,
            jsEventListeners: pageMetrics.jsEventListeners,
        },
        storage,
        indexedDb: {
            siteUsageDays: db.siteUsageDays,
            watchHistoryDays: db.watchHistoryDays,
            videoMetaCount: db.videoMetaCount,
            totalBytes: db.totalBytes,
        },
        chromiumProcesses: readProcessRss(opts.profileDir, opts.extId),
    };
}

async function readPageTimings(page: Page): Promise<{
    navNowMs: number;
    domContentLoadedMs: number | null;
    fcpMs: number | null;
    textLength: number;
}> {
    return await page.evaluate(() => {
        const nav = performance.getEntriesByType("navigation")[0] as
            | PerformanceNavigationTiming
            | undefined;
        const fcp = performance
            .getEntriesByType("paint")
            .find((p) => p.name === "first-contentful-paint");
        const root = document.getElementById("root") ?? document.body;
        return {
            navNowMs: performance.now(),
            domContentLoadedMs: nav ? nav.domContentLoadedEventEnd : null,
            fcpMs: fcp ? fcp.startTime : null,
            textLength: (root?.innerText || "").trim().length,
        };
    });
}

export async function measurePopupPerf(opts: {
    target: string;
    url: string;
    viewport?: { width: number; height: number };
    cached: boolean;
    runs: number;
    mainPage: Page;
    serviceWorker: Worker;
    cdpPort?: number;
    extId: string;
    issues: RuntimeIssue[];
}): Promise<PopupPerfReport> {
    if (!opts.cdpPort) throw new Error("CDP port is required to measure popup performance.");

    if (opts.viewport) await opts.mainPage.setViewportSize(opts.viewport);
    await opts.mainPage.goto(opts.url, { waitUntil: "domcontentloaded" });
    await waitForSettle(opts.mainPage, 6000);
    await opts.mainPage.waitForTimeout(300);

    const popupController = createToolbarPopupController({
        getMainPage: () => opts.mainPage,
        serviceWorker: opts.serviceWorker,
        cdpPort: opts.cdpPort,
        extId: opts.extId,
        issues: opts.issues,
        defaultTimeoutMs: 5000,
    });

    if (opts.cached) {
        await popupController.withPopup(async (popupPage) => {
            await waitForSettle(popupPage, 8000);
        });
    }

    const samples: PopupPerfSample[] = [];
    let popupHeapUsedBytes: number | null = null;
    let popupDomNodes: number | null = null;

    for (let i = 1; i <= opts.runs; i++) {
        if (!opts.cached) await clearMediaCacheKeys(opts.serviceWorker);

        await popupController.withPopup(async (popupPage, timing) => {
            const settled = await waitForSettle(popupPage, {
                timeoutMs: 10_000,
                requireFormats: true,
                settleDelayMs: 0,
            });
            if (!settled) {
                throw new Error("Timed out waiting for popup format rows to settle.");
            }
            const openToSettledMs = performance.now() - timing.startedAt;
            const timings = await readPageTimings(popupPage);

            if (i === opts.runs) {
                const cdpMetrics = await readPageCdpMetrics(popupPage);
                popupHeapUsedBytes = cdpMetrics.usedHeapBytes;
                popupDomNodes = cdpMetrics.domNodes;
            }

            samples.push({
                run: i,
                openToTargetMs: round1(timing.openToTargetMs),
                openToSettledMs: round1(openToSettledMs),
                popupNavToSettledMs: round1(timings.navNowMs),
                domContentLoadedMs:
                    timings.domContentLoadedMs !== null ? round1(timings.domContentLoadedMs) : null,
                fcpMs: timings.fcpMs !== null ? round1(timings.fcpMs) : null,
                formatRowsTextLength: timings.textLength,
            });
        });
    }

    const mediaCacheKeysAfter = await readMediaCacheKeys(opts.serviceWorker);
    return {
        target: opts.target,
        url: opts.url,
        cached: opts.cached,
        runs: opts.runs,
        samples,
        summary: {
            openToSettledMs: summarizeColdWarm(samples.map((s) => s.openToSettledMs)),
            popupNavToSettledMs: summarizeColdWarm(samples.map((s) => s.popupNavToSettledMs)),
            domContentLoadedMs: summarizeColdWarmOptional(samples.map((s) => s.domContentLoadedMs)),
            fcpMs: summarizeColdWarmOptional(samples.map((s) => s.fcpMs)),
        },
        popupHeapUsedBytes,
        popupDomNodes,
        mediaCacheKeysAfter,
    };
}

export async function measureDashboardPerf(opts: {
    target: string;
    url: string;
    viewport?: { width: number; height: number };
    seed: string | null;
    runs: number;
    mainPage: Page;
    serviceWorker: Worker;
}): Promise<DashboardPerfReport> {
    if (!opts.url.includes("/dashboard.html")) {
        throw new Error(`perf dashboard needs a dashboard target, got ${opts.target}.`);
    }
    if (opts.viewport) await opts.mainPage.setViewportSize(opts.viewport);
    const db = await inspectDb(opts.serviceWorker);
    const expectsChart = opts.url.includes("#/daily")
        ? db.siteUsageDays > 0
        : opts.url.includes("#/sites")
          ? Object.values(db.siteTotals).some((bytes) => bytes >= CONFIG.MIN_CHARTED_SITE_BYTES)
          : false;

    const samples: DashboardPerfSample[] = [];
    let pageHeapUsedBytes: number | null = null;
    let pageDomNodes: number | null = null;
    let pageEventListeners: number | null = null;
    let pageCpu: CpuBreakdown | null = null;

    for (let i = 1; i <= opts.runs; i++) {
        await opts.mainPage.goto("about:blank", { waitUntil: "domcontentloaded" });
        const isLastRun = i === opts.runs;
        // The main tab is reused across runs, so CPU is measured as a delta around this load.
        const cpuWindow = isLastRun ? await startCpuWindow(opts.mainPage) : null;
        try {
            const t0 = performance.now();
            await opts.mainPage.goto(opts.url, { waitUntil: "domcontentloaded" });
            await opts.mainPage.waitForFunction(
                (needChart: boolean) => {
                    const root = document.getElementById("root");
                    if (!root) return false;
                    if (root.innerText.trim().length === 0) return false;
                    if (root.querySelector('[data-slot="skeleton"], .animate-spin')) return false;
                    if (needChart && !root.querySelector(".recharts-bar-rectangle")) return false;
                    return true;
                },
                expectsChart,
                { timeout: 10_000 },
            );
            // Read the page's clock at the ready moment, so later reads (CPU, timings) are excluded.
            const navToDataReadyMs = await opts.mainPage.evaluate(async () => {
                if (document.fonts?.ready) await document.fonts.ready;
                await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
                return performance.now();
            });
            const wallToDataReadyMs = performance.now() - t0;
            // End the CPU window before our own timing/heap reads run in the page.
            if (cpuWindow) pageCpu = await endCpuWindow(cpuWindow);
            const timings = await readPageTimings(opts.mainPage);

            if (cpuWindow) {
                const cdpMetrics = await readPageCdpMetrics(opts.mainPage, { cdp: cpuWindow.cdp });
                pageHeapUsedBytes = cdpMetrics.usedHeapBytes;
                pageDomNodes = cdpMetrics.domNodes;
                pageEventListeners = cdpMetrics.jsEventListeners;
            }

            samples.push({
                run: i,
                wallToDataReadyMs: round1(wallToDataReadyMs),
                navToDataReadyMs: round1(navToDataReadyMs),
                domContentLoadedMs:
                    timings.domContentLoadedMs !== null ? round1(timings.domContentLoadedMs) : null,
                fcpMs: timings.fcpMs !== null ? round1(timings.fcpMs) : null,
            });
        } finally {
            // Detach even when a run times out, so Performance is not left enabled.
            await cpuWindow?.cdp.detach().catch(() => {});
        }
    }

    return {
        target: opts.target,
        url: opts.url,
        seed: opts.seed,
        runs: opts.runs,
        dbDays: db.siteUsageDays,
        dbVideos: db.videoMetaCount,
        samples,
        summary: {
            wallToDataReadyMs: summarizeColdWarm(samples.map((s) => s.wallToDataReadyMs)),
            navToDataReadyMs: summarizeColdWarm(samples.map((s) => s.navToDataReadyMs)),
            domContentLoadedMs: summarizeColdWarmOptional(samples.map((s) => s.domContentLoadedMs)),
            fcpMs: summarizeColdWarmOptional(samples.map((s) => s.fcpMs)),
        },
        pageHeapUsedBytes,
        pageDomNodes,
        pageEventListeners,
        pageCpu,
    };
}
