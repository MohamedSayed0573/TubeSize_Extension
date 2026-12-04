import type { Command } from "commander";

import {
    type BundleBudgetEvaluation,
    type BundlePerfReport,
    type DashboardPerfReport,
    evaluateBundleBudgets,
    measureBundle,
    type MemoryPerfReport,
    type MetricSummary,
    type PopupPerfReport,
} from "../perf";
import {
    call,
    formatSiBytes,
    maybeSaveJson,
    out,
    parsePositiveIntOption,
    report,
    ROOT,
    type SetExitCode,
} from "./shared";

function formatSummaryMs(s: MetricSummary | null): string {
    if (!s) return "n/a";
    return `median ${s.median} ms (min ${s.min}, p95 ${s.p95}, max ${s.max}, n=${s.runs})`;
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

function printBundleBudgets(evaluation: BundleBudgetEvaluation): void {
    out("Bundle Size Budgets (decimal SI)");
    const metricWidth = Math.max(...evaluation.checks.map((c) => c.metric.length), 5);
    for (const check of evaluation.checks) {
        const mark = check.passed ? "✓" : "✗";
        const targetLabel = check.target.padEnd(11);
        const metricLabel = check.metric.padEnd(metricWidth);
        if (check.metric === "react-compiler") {
            const count = check.actualBytes ?? 0;
            const detail = check.passed
                ? `${count} compiled chunk(s)`
                : "0 compiled chunks (enable React Compiler in wxt.config.ts)";
            out(`  [${mark}] ${targetLabel}  ${metricLabel}  ${detail}`);
            continue;
        }
        if (check.reason === "unbudgeted-content-script") {
            const actual =
                check.actualBytes === null ? "missing" : formatSiBytes(check.actualBytes);
            out(
                `  [${mark}] ${targetLabel}  ${metricLabel}  ${actual} (unbudgeted content script)`,
            );
            continue;
        }
        if (check.actualBytes === null) {
            const detail =
                check.reason === "missing-build"
                    ? "missing build"
                    : check.reason === "invalid-manifest"
                      ? "missing or invalid manifest.json content_scripts"
                      : "missing file";
            out(
                `  [${mark}] ${targetLabel}  ${metricLabel}  missing / ${formatSiBytes(check.budgetBytes)} (${detail})`,
            );
            continue;
        }
        const delta = check.passed
            ? ""
            : ` (+${formatSiBytes(check.actualBytes - check.budgetBytes)} over)`;
        out(
            `  [${mark}] ${targetLabel}  ${metricLabel}  ${formatSiBytes(check.actualBytes)} / ${formatSiBytes(check.budgetBytes)}${delta}`,
        );
    }
    if (evaluation.passed) {
        out(`All ${evaluation.checks.length} bundle size budgets passed.`);
    } else {
        out(
            `FAIL: ${evaluation.failures.length} of ${evaluation.checks.length} bundle size budget check(s) failed.`,
        );
    }
}

function printPopupPerf(rep: PopupPerfReport): void {
    out(`Popup Size Estimation Perf — ${rep.target} (${rep.cached ? "cached" : "uncached"})`);
    out(`  Popup internal settle: ${formatSummaryMs(rep.summary.popupNavToSettledMs)}`);
    out(`  End-to-end open→ready: ${formatSummaryMs(rep.summary.openToSettledMs)}`);
    out(`  DOMContentLoaded:      ${formatSummaryMs(rep.summary.domContentLoadedMs)}`);
    out(
        `  First Contentful Paint:${rep.summary.fcpMs ? ` ${formatSummaryMs(rep.summary.fcpMs)}` : " n/a"}`,
    );
    if (rep.popupHeapUsedBytes !== null) {
        out(
            `  Popup heap / DOM:      ${formatSiBytes(rep.popupHeapUsedBytes)} / ${rep.popupDomNodes ?? "?"} nodes`,
        );
    }
    out(`  Media cache keys:      ${JSON.stringify(rep.mediaCacheKeysAfter)}`);
}

function printDashboardPerf(rep: DashboardPerfReport): void {
    out(`Dashboard Load Perf — ${rep.target} (DB: ${rep.dbDays} days, ${rep.dbVideos} videos)`);
    out(`  Nav→data ready:        ${formatSummaryMs(rep.summary.navToDataReadyMs)}`);
    out(`  Wall→data ready:       ${formatSummaryMs(rep.summary.wallToDataReadyMs)}`);
    out(`  DOMContentLoaded:      ${formatSummaryMs(rep.summary.domContentLoadedMs)}`);
    out(
        `  First Contentful Paint:${rep.summary.fcpMs ? ` ${formatSummaryMs(rep.summary.fcpMs)}` : " n/a"}`,
    );
    if (rep.pageHeapUsedBytes !== null) {
        out(
            `  Page heap / DOM:       ${formatSiBytes(rep.pageHeapUsedBytes)} / ${rep.pageDomNodes ?? "?"} nodes / ${rep.pageEventListeners ?? "?"} listeners`,
        );
    }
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
        `  IndexedDB:             ${rep.indexedDb.siteUsageDays} days, ${rep.indexedDb.videoMetaCount} videos, ${formatSiBytes(rep.indexedDb.totalBytes)} recorded`,
    );
    if (rep.chromiumProcesses) {
        const types = Object.entries(rep.chromiumProcesses.byType)
            .toSorted(([, a], [, b]) => b.rssBytes - a.rssBytes)
            .map(([t, info]) => `${t}x${info.count}=${formatSiBytes(info.rssBytes)}`)
            .join(", ");
        out(
            `  Chromium session RSS:  ${formatSiBytes(rep.chromiumProcesses.totalRssBytes)} (${rep.chromiumProcesses.processCount} procs: ${types})`,
        );
    }
}

export function registerPerfCommand(program: Command, setExitCode: SetExitCode): void {
    program
        .command("perf [subcmd]")
        .description("Benchmark performance: bundle | popup | dashboard | memory | all")
        .option("--target <target>", "Target fixture or dashboard route")
        .option("--runs <n>", "Number of benchmark iterations", parsePositiveIntOption, 3)
        .option("--cached", "Measure cached popup open", false)
        .option("--seed <mode>", "Seed mode before dashboard benchmark (full|heavy|empty)")
        .option("--check", "Enforce bundle size budgets", false)
        .option("--json", "Emit JSON report", false)
        .option("--save <file>", "Save JSON report to a file")
        .action(
            async (
                sub = "all",
                opts: {
                    target?: string;
                    runs: number;
                    cached: boolean;
                    seed?: string;
                    check: boolean;
                    json: boolean;
                    save?: string;
                },
            ) => {
                if (sub === "bundle") {
                    const bundleReport = measureBundle(ROOT);
                    if (opts.check) {
                        const budgets = evaluateBundleBudgets(bundleReport);
                        const payload = { ...bundleReport, budgets };
                        if (budgets.missingBuilds.length > 0) {
                            const missing = budgets.missingBuilds
                                .map((t) => `.output/${t}`)
                                .join(", ");
                            const hint = `INCONCLUSIVE: Missing build(s): ${missing}. Run "bun run build && bun run build:firefox" first.`;
                            if (opts.json) {
                                out(JSON.stringify(payload, null, 2));
                                process.stderr.write(`${hint}\n`);
                            } else {
                                out(hint);
                            }
                            maybeSaveJson(opts.save, payload, opts.json);
                            setExitCode(2);
                            return;
                        }
                        if (opts.json) {
                            out(JSON.stringify(payload, null, 2));
                        } else {
                            printBundlePerf(bundleReport);
                            out("");
                            printBundleBudgets(budgets);
                        }
                        maybeSaveJson(opts.save, payload, opts.json);
                        setExitCode(budgets.passed ? 0 : 1);
                        return;
                    }
                    if (!bundleReport.chrome && !bundleReport.firefox) {
                        out(
                            'INCONCLUSIVE: No build found under .output/. Run "bun run build" first.',
                        );
                        setExitCode(2);
                        return;
                    }
                    if (opts.json) out(JSON.stringify(bundleReport, null, 2));
                    else printBundlePerf(bundleReport);
                    maybeSaveJson(opts.save, bundleReport, opts.json);
                    setExitCode(0);
                    return;
                }

                if (sub === "popup") {
                    const target = opts.target ?? "fixture:youtube-vod";
                    const data = await call("/perf/popup", {
                        target,
                        runs: opts.runs,
                        cached: opts.cached,
                    });
                    const perfReport = data.report as PopupPerfReport;
                    if (opts.json) out(JSON.stringify(perfReport, null, 2));
                    else printPopupPerf(perfReport);
                    maybeSaveJson(opts.save, perfReport, opts.json);
                    setExitCode(report(data));
                    return;
                }

                if (sub === "dashboard") {
                    const target = opts.target ?? "daily";
                    const data = await call("/perf/dashboard", {
                        target,
                        runs: opts.runs,
                        seed: opts.seed,
                    });
                    const perfReport = data.report as DashboardPerfReport;
                    if (opts.json) out(JSON.stringify(perfReport, null, 2));
                    else printDashboardPerf(perfReport);
                    maybeSaveJson(opts.save, perfReport, opts.json);
                    setExitCode(report(data));
                    return;
                }

                if (sub === "memory") {
                    const data = await call("/perf/memory", {});
                    const perfReport = data.report as MemoryPerfReport;
                    if (opts.json) out(JSON.stringify(perfReport, null, 2));
                    else printMemoryPerf(perfReport);
                    maybeSaveJson(opts.save, perfReport, opts.json);
                    setExitCode(report(data));
                    return;
                }

                if (sub === "all") {
                    const bundleReport = measureBundle(ROOT);
                    const ytCold = await call("/perf/popup", {
                        target: "fixture:youtube-vod",
                        runs: opts.runs,
                        cached: false,
                    });
                    const ytWarm = await call("/perf/popup", {
                        target: "fixture:youtube-vod",
                        runs: opts.runs,
                        cached: true,
                    });
                    const twCold = await call("/perf/popup", {
                        target: "fixture:twitch-live",
                        runs: opts.runs,
                        cached: false,
                    });
                    const dashDaily = await call("/perf/dashboard", {
                        target: "daily",
                        runs: opts.runs,
                        seed: opts.seed ?? "full",
                    });
                    const dashSites = await call("/perf/dashboard", {
                        target: "sites",
                        runs: opts.runs,
                    });
                    const mem = await call("/perf/memory", {});

                    const combined = {
                        bundle: bundleReport,
                        popup: {
                            youtubeVodUncached: ytCold.report as PopupPerfReport,
                            youtubeVodCached: ytWarm.report as PopupPerfReport,
                            twitchLiveUncached: twCold.report as PopupPerfReport,
                        },
                        dashboard: {
                            daily: dashDaily.report as DashboardPerfReport,
                            sites: dashSites.report as DashboardPerfReport,
                        },
                        memory: mem.report as MemoryPerfReport,
                    };
                    if (opts.json) {
                        out(JSON.stringify(combined, null, 2));
                    } else {
                        printBundlePerf(combined.bundle);
                        out("");
                        printPopupPerf(combined.popup.youtubeVodUncached);
                        out("");
                        printPopupPerf(combined.popup.youtubeVodCached);
                        out("");
                        printPopupPerf(combined.popup.twitchLiveUncached);
                        out("");
                        printDashboardPerf(combined.dashboard.daily);
                        out("");
                        printDashboardPerf(combined.dashboard.sites);
                        out("");
                        printMemoryPerf(combined.memory);
                    }
                    maybeSaveJson(opts.save, combined, opts.json);
                    const allIssues = [ytCold, ytWarm, twCold, dashDaily, dashSites, mem].flatMap(
                        (r) => r.newIssues ?? [],
                    );
                    setExitCode(report({ newIssues: allIssues }));
                    return;
                }

                out(
                    `Unknown perf subcommand "${sub}". Use: bundle | popup | dashboard | memory | all`,
                );
                setExitCode(1);
            },
        );
}
