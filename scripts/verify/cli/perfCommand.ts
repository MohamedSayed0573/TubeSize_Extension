import { readFileSync } from "node:fs";

import type { Command } from "commander";

import {
    type BundlePerfReport,
    type ColdWarmSummary,
    type CpuBreakdown,
    type DashboardPerfReport,
    measureBundle,
    type MemoryPerfReport,
    type PopupPerfReport,
} from "../perf";
import type { SessionState, VerifyResponse } from "../protocol";
import { runStart } from "./sessionCommand";
import {
    call,
    formatSiBytes,
    maybeSaveJson,
    out,
    parsePositiveIntOption,
    report,
    readSession,
    ROOT,
    runStop,
    type SetExitCode,
} from "./shared";

const PERF_SUBCOMMANDS = new Set(["bundle", "popup", "dashboard", "memory", "all"]);

/** p95 is only meaningful with enough samples; below this it just repeats the max. */
const MIN_RUNS_FOR_P95 = 20;

function formatColdWarm(s: ColdWarmSummary | null): string {
    if (!s) return "n/a";
    const cold = `cold ${s.coldMs} ms`;
    if (!s.warm) return cold;
    const w = s.warm;
    const p95 = w.runs >= MIN_RUNS_FOR_P95 ? `, p95 ${w.p95}` : "";
    return `${cold} · warm median ${w.median} ms (min ${w.min}${p95}, max ${w.max}, n=${w.runs})`;
}

function formatCpu(cpu: CpuBreakdown | null, runs: number): string {
    if (!cpu) return "n/a";
    const which = runs > 1 ? "last (warm) run" : "single run";
    return `${cpu.taskMs} ms total — script ${cpu.scriptMs} · layout ${cpu.layoutMs} · style ${cpu.recalcStyleMs} · other ${cpu.otherMs} (${which})`;
}

function printBundlePerf(rep: BundlePerfReport): void {
    out("Bundle Size (decimal SI)");
    for (const [label, b] of [
        ["chrome-mv3", rep.chrome],
        ["firefox-mv3", rep.firefox],
    ] as const) {
        if (!b) {
            out(`  ${label}: not built`);
            continue;
        }
        out(`  ${label}: ${formatSiBytes(b.totalBytes)} across ${b.fileCount} files (${b.dir})`);
        const cats = Object.entries(b.categories)
            .toSorted(([, a], [, c]) => c - a)
            .map(([k, v]) => `${k}=${formatSiBytes(v)}`)
            .join(", ");
        out(`    Categories: ${cats}`);
        const top = b.largestFiles
            .slice(0, 5)
            .map((f) => `${f.path} (${formatSiBytes(f.bytes)})`)
            .join(", ");
        out(`    Largest:    ${top}`);
        if (b.manifestContentScripts) {
            const injectedBytes = b.manifestContentScripts.reduce(
                (sum, p) => sum + (b.fileBytes[p] ?? 0),
                0,
            );
            out(
                `    Injected:   ${formatSiBytes(injectedBytes)} across ${b.manifestContentScripts.length} manifest content_scripts asset(s) (${b.manifestContentScripts.join(", ")})`,
            );
        }
    }
}

function printPopupPerf(rep: PopupPerfReport): void {
    out(`Popup Size Estimation Perf — ${rep.target} (${rep.cached ? "cached" : "uncached"})`);
    out(`  Popup internal settle: ${formatColdWarm(rep.summary.popupNavToSettledMs)}`);
    out(`  End-to-end open→ready: ${formatColdWarm(rep.summary.openToSettledMs)}`);
    out(`  DOMContentLoaded:      ${formatColdWarm(rep.summary.domContentLoadedMs)}`);
    out(`  First Contentful Paint: ${formatColdWarm(rep.summary.fcpMs)}`);
    if (rep.popupHeapUsedBytes !== null) {
        out(
            `  Popup heap / DOM:      ${formatSiBytes(rep.popupHeapUsedBytes)} / ${rep.popupDomNodes ?? "?"} nodes`,
        );
    }
    out(`  Media cache keys:      ${JSON.stringify(rep.mediaCacheKeysAfter)}`);
}

function printDashboardPerf(rep: DashboardPerfReport): void {
    out(`Dashboard Load Perf — ${rep.target} (DB: ${rep.dbDays} days, ${rep.dbVideos} videos)`);
    out(`  Nav→data ready:        ${formatColdWarm(rep.summary.navToDataReadyMs)}`);
    out(`  Wall→data ready:       ${formatColdWarm(rep.summary.wallToDataReadyMs)}`);
    out(`  DOMContentLoaded:      ${formatColdWarm(rep.summary.domContentLoadedMs)}`);
    out(`  First Contentful Paint: ${formatColdWarm(rep.summary.fcpMs)}`);
    if (rep.pageHeapUsedBytes !== null) {
        out(
            `  Page heap / DOM:       ${formatSiBytes(rep.pageHeapUsedBytes)} / ${rep.pageDomNodes ?? "?"} nodes / ${rep.pageEventListeners ?? "?"} listeners`,
        );
    }
    out(`  Main-thread CPU:       ${formatCpu(rep.pageCpu, rep.runs)}`);
}

function printMemoryPerf(rep: MemoryPerfReport): void {
    out("Extension Memory & Storage Footprint");
    if (rep.serviceWorker) {
        out(
            `  Service worker heap:   ${formatSiBytes(rep.serviceWorker.usedHeapBytes)} used / ${formatSiBytes(rep.serviceWorker.totalHeapBytes)} total (embedder ${formatSiBytes(rep.serviceWorker.embedderHeapUsedBytes)})`,
        );
    } else {
        out("  Service worker heap:   unavailable");
    }
    out(
        `  Active ${rep.activePage.surface.padEnd(5)} heap:     ${rep.activePage.usedHeapBytes !== null ? formatSiBytes(rep.activePage.usedHeapBytes) : "n/a"} (${rep.activePage.domNodes ?? "?"} nodes, ${rep.activePage.jsEventListeners ?? "?"} listeners) — ${rep.activePage.url}`,
    );
    out(
        `  chrome.storage:        local=${formatSiBytes(rep.storage.localBytes)}, sync=${formatSiBytes(rep.storage.syncBytes)}`,
    );
    out(
        `  IndexedDB:             ${rep.indexedDb.siteUsageDays} days, ${rep.indexedDb.videoMetaCount} videos (usage recorded in data: ${formatSiBytes(rep.indexedDb.totalBytes)})`,
    );
    if (rep.chromiumProcesses) {
        const types = Object.entries(rep.chromiumProcesses.byType)
            .toSorted(([, a], [, b]) => b.rssBytes - a.rssBytes)
            .map(([t, info]) => `${t}x${info.count}=${formatSiBytes(info.rssBytes)}`)
            .join(", ");
        out(
            `  Chromium RSS (whole browser): ${formatSiBytes(rep.chromiumProcesses.totalRssBytes)} (${rep.chromiumProcesses.processCount} procs: ${types})`,
        );
    }
}

/** Leaf keys that are per-run detail or redundant with `median`; skipped when comparing. */
const COMPARE_SKIP_KEYS = new Set([
    "samples",
    "fileBytes",
    "largestFiles",
    "mediaCacheKeysAfter",
    "byType",
    "min",
    "max",
    "mean",
    "p95",
    "runs",
]);

/** Flattens a report's numeric leaves to `a.b.c` paths for comparison. */
export function flattenMetrics(value: unknown, prefix = "", into = new Map<string, number>()) {
    if (typeof value === "number" && Number.isFinite(value)) {
        into.set(prefix, value);
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
        for (const [key, child] of Object.entries(value)) {
            if (COMPARE_SKIP_KEYS.has(key)) continue;
            flattenMetrics(child, prefix ? `${prefix}.${key}` : key, into);
        }
    }
    return into;
}

export interface MetricDelta {
    metric: string;
    baseline: number;
    current: number;
    delta: number;
    /** null when the baseline is 0. */
    percent: number | null;
}

/** Metrics present in both reports, largest relative change first. */
export function compareReports(baseline: unknown, current: unknown): MetricDelta[] {
    const before = flattenMetrics(baseline);
    const rows: MetricDelta[] = [];
    for (const [metric, value] of flattenMetrics(current)) {
        const old = before.get(metric);
        if (old === undefined) continue;
        const delta = Math.round((value - old) * 10) / 10;
        const percent = old === 0 ? null : Math.round(((value - old) / old) * 1000) / 10;
        rows.push({ metric, baseline: old, current: value, delta, percent });
    }
    return rows.toSorted((a, b) => Math.abs(b.percent ?? 0) - Math.abs(a.percent ?? 0));
}

function printComparison(file: string, rows: MetricDelta[]): void {
    out(`\nCompared with ${file} (${rows.length} shared metrics, largest change first):`);
    if (rows.length === 0) {
        out("  No shared metrics. Was the baseline saved from the same perf subcommand?");
        return;
    }
    const width = Math.max(...rows.map((r) => r.metric.length));
    for (const r of rows) {
        const pct = r.percent === null ? "n/a" : `${r.percent > 0 ? "+" : ""}${r.percent}%`;
        out(`  ${r.metric.padEnd(width)}  ${r.baseline} → ${r.current}  (${pct})`);
    }
}

/**
 * Runs `measure` against a session: by default a temporary one started and stopped here
 * (so an agent's own session is left untouched), or the running one with `reuse`. The
 * session is pinned for every request, and only the process started here is ever stopped,
 * including on Ctrl+C or a startup timeout.
 */
async function withPerfSession(
    reuse: boolean,
    log: (line: string) => void,
    json: boolean,
    startTarget: "blank" | "daily",
    measure: (session: SessionState) => Promise<number>,
): Promise<number> {
    const existing = readSession();
    if (reuse) {
        if (existing) return await measure(existing);
        log('INCONCLUSIVE: --reuse-session needs a running session. Run "bun run verify start".');
        return 2;
    }
    if (existing) {
        log(
            `INCONCLUSIVE: A verify session is already running (pid ${existing.pid}). Pass --reuse-session to measure it, or run "bun run verify stop" first.`,
        );
        return 2;
    }

    let spawnedPid: number | undefined;
    // The server shuts its browser down and removes its profile on SIGTERM.
    const killSpawned = () => {
        try {
            if (spawnedPid) process.kill(spawnedPid, "SIGTERM");
        } catch {
            // Already stopped.
        }
    };
    // Bun skips "exit" listeners on signals, so Ctrl+C needs its own handlers.
    const onSignal = (signal: NodeJS.Signals) => {
        killSpawned();
        process.exit(signal === "SIGINT" ? 130 : 143);
    };
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
    // `call` exits the process on failure; make sure the temporary browser dies with it.
    process.once("exit", killSpawned);
    try {
        log("Starting a temporary verify session for perf…");
        const startCode = await runStart(
            { target: startTarget, seed: "full", lang: "en", build: false, timeout: 40_000, json },
            log,
            (pid) => {
                spawnedPid = pid;
            },
        );
        if (startCode !== 0) return startCode;
        const session = readSession();
        if (!session || session.pid !== spawnedPid) {
            log("FAIL: The session state file does not belong to the temporary perf session.");
            return 1;
        }
        return await measure(session);
    } finally {
        process.off("SIGINT", onSignal);
        process.off("SIGTERM", onSignal);
        process.off("exit", killSpawned);
        // Stops it cleanly (and removes its state file) only if the state file is still ours…
        await runStop(true, spawnedPid);
        // …and covers a server that never published state (e.g. startup timed out).
        killSpawned();
    }
}

export function registerPerfCommand(program: Command, setExitCode: SetExitCode): void {
    program
        .command("perf [subcmd]")
        .description("Benchmark performance: bundle | popup | dashboard | memory | all")
        .option("--target <target>", "Target fixture or dashboard route")
        .option(
            "--runs <n>",
            "Runs per measurement: run 1 is reported as cold, the rest as warm",
            parsePositiveIntOption,
            5,
        )
        .option("--cached", "Measure cached popup open", false)
        .option("--seed <mode>", "Seed mode before dashboard benchmark (full|heavy|empty)")
        .option("--json", "Emit JSON report", false)
        .option("--save <file>", "Save JSON report to a file")
        .option("--compare <file>", "Compare against a report saved earlier with --save")
        .option(
            "--reuse-session",
            "Measure the running verify session instead of a temporary one",
            false,
        )
        .addHelpText(
            "after",
            `
Sessions:
  bundle reads .output/ and needs no browser.
  popup, dashboard, memory and all start a temporary verify session, measure, and stop it.
  With --reuse-session they measure the session from "bun run verify start" instead; it is
  left navigated and with a changed media cache afterwards.

Timings:
  Each measurement reports the first run as cold (one-off startup costs) and the median of
  the remaining runs as warm (p95 appears from --runs 21, max 50). Heap figures are read after forcing garbage collection.
  Dashboard main-thread CPU splits the last run's CPU time into script, layout, style recalculation
  and other (parsing, paint, GC, …), to show whether a page is JS-bound or rendering-bound.`,
        )
        .action(
            async (
                sub = "all",
                opts: {
                    target?: string;
                    runs: number;
                    cached: boolean;
                    seed?: string;
                    json: boolean;
                    save?: string;
                    compare?: string;
                    reuseSession: boolean;
                },
            ) => {
                // Diagnostics go to stderr under --json so stdout stays parseable.
                const log = opts.json ? (line: string) => process.stderr.write(`${line}\n`) : out;

                if (!PERF_SUBCOMMANDS.has(sub)) {
                    log(
                        `Unknown perf subcommand "${sub}". Use: bundle | popup | dashboard | memory | all`,
                    );
                    setExitCode(1);
                    return;
                }

                let baseline: unknown;
                if (opts.compare) {
                    try {
                        baseline = JSON.parse(readFileSync(opts.compare, "utf8"));
                    } catch (err) {
                        log(
                            `FAIL: Cannot read --compare file ${opts.compare}: ${err instanceof Error ? err.message : String(err)}`,
                        );
                        setExitCode(1);
                        return;
                    }
                }

                /** Prints or emits the report (plus comparison) and saves it; returns the exit code. */
                const finish = (
                    perfReport: unknown,
                    print: () => void,
                    newIssues: VerifyResponse["newIssues"] = [],
                ): number => {
                    const comparison =
                        baseline === undefined ? undefined : compareReports(baseline, perfReport);
                    if (opts.json) {
                        out(
                            JSON.stringify(
                                comparison ? { report: perfReport, comparison } : perfReport,
                                null,
                                2,
                            ),
                        );
                    } else {
                        print();
                        if (comparison) printComparison(opts.compare!, comparison);
                    }
                    maybeSaveJson(opts.save, perfReport, opts.json);
                    return report({ newIssues });
                };

                if (sub === "bundle") {
                    const bundleReport = measureBundle(ROOT);
                    if (!bundleReport.chrome && !bundleReport.firefox) {
                        log(
                            'INCONCLUSIVE: No build found under .output/. Run "bun run build" first.',
                        );
                        setExitCode(2);
                        return;
                    }
                    setExitCode(finish(bundleReport, () => printBundlePerf(bundleReport)));
                    return;
                }

                setExitCode(
                    await withPerfSession(
                        opts.reuseSession,
                        log,
                        opts.json,
                        // Timing runs start on a blank page so the first dashboard load is
                        // genuinely cold; memory alone needs an extension page to measure.
                        sub === "memory" ? "daily" : "blank",
                        async (session) => {
                            const perfCall = (endpoint: string, payload: Record<string, unknown>) =>
                                call(endpoint, payload, session);
                            if (sub === "popup") {
                                const data = await perfCall("/perf/popup", {
                                    target: opts.target ?? "fixture:youtube-vod",
                                    runs: opts.runs,
                                    cached: opts.cached,
                                });
                                const perfReport = data.report as PopupPerfReport;
                                return finish(
                                    perfReport,
                                    () => printPopupPerf(perfReport),
                                    data.newIssues,
                                );
                            }

                            if (sub === "dashboard") {
                                const data = await perfCall("/perf/dashboard", {
                                    target: opts.target ?? "daily",
                                    runs: opts.runs,
                                    seed: opts.seed,
                                });
                                const perfReport = data.report as DashboardPerfReport;
                                return finish(
                                    perfReport,
                                    () => printDashboardPerf(perfReport),
                                    data.newIssues,
                                );
                            }

                            if (sub === "memory") {
                                const data = await perfCall("/perf/memory", {});
                                const perfReport = data.report as MemoryPerfReport;
                                return finish(
                                    perfReport,
                                    () => printMemoryPerf(perfReport),
                                    data.newIssues,
                                );
                            }

                            const bundleReport = measureBundle(ROOT);
                            const ytUncached = await perfCall("/perf/popup", {
                                target: "fixture:youtube-vod",
                                runs: opts.runs,
                                cached: false,
                            });
                            const ytCached = await perfCall("/perf/popup", {
                                target: "fixture:youtube-vod",
                                runs: opts.runs,
                                cached: true,
                            });
                            const twUncached = await perfCall("/perf/popup", {
                                target: "fixture:twitch-live",
                                runs: opts.runs,
                                cached: false,
                            });
                            const dashDaily = await perfCall("/perf/dashboard", {
                                target: "daily",
                                runs: opts.runs,
                                seed: opts.seed ?? "full",
                            });
                            const dashSites = await perfCall("/perf/dashboard", {
                                target: "sites",
                                runs: opts.runs,
                            });
                            const mem = await perfCall("/perf/memory", {});

                            const combined = {
                                bundle: bundleReport,
                                popup: {
                                    youtubeVodUncached: ytUncached.report as PopupPerfReport,
                                    youtubeVodCached: ytCached.report as PopupPerfReport,
                                    twitchLiveUncached: twUncached.report as PopupPerfReport,
                                },
                                dashboard: {
                                    daily: dashDaily.report as DashboardPerfReport,
                                    sites: dashSites.report as DashboardPerfReport,
                                },
                                memory: mem.report as MemoryPerfReport,
                            };
                            const sections = [
                                () => printBundlePerf(combined.bundle),
                                () => printPopupPerf(combined.popup.youtubeVodUncached),
                                () => printPopupPerf(combined.popup.youtubeVodCached),
                                () => printPopupPerf(combined.popup.twitchLiveUncached),
                                () => printDashboardPerf(combined.dashboard.daily),
                                () => printDashboardPerf(combined.dashboard.sites),
                                () => printMemoryPerf(combined.memory),
                            ];
                            return finish(
                                combined,
                                () =>
                                    sections.forEach((print, idx) => {
                                        if (idx > 0) out("");
                                        print();
                                    }),
                                [
                                    ytUncached,
                                    ytCached,
                                    twUncached,
                                    dashDaily,
                                    dashSites,
                                    mem,
                                ].flatMap((r) => r.newIssues ?? []),
                            );
                        },
                    ),
                );
            },
        );
}
