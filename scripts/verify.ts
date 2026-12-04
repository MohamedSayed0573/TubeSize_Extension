import { spawn } from "node:child_process";
import {
    closeSync,
    existsSync,
    mkdirSync,
    openSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { Command, InvalidArgumentError } from "commander";
import { filesize } from "filesize";
import { z } from "zod";

import {
    findChromiumExecutable,
    getLatestMtimeMs,
    inspectUiReadiness,
    launchExtension,
    readPageSummary,
    type RuntimeIssue,
    type UiReadinessResult,
    waitForSettle,
    withManagedSession,
} from "./verify/browser";
import { findFirefoxExecutable, launchFirefoxExtension } from "./verify/firefox/browser";
import { runFirefoxSmoke } from "./verify/firefox/smoke";
import {
    isLiveCheckName,
    LIVE_CHECK_NAMES,
    type LiveCheckName,
    type LiveCheckResult,
    type LiveReport,
    runLiveValidation,
} from "./verify/live";
import {
    type BundleBudgetEvaluation,
    type BundlePerfReport,
    type DashboardPerfReport,
    evaluateBundleBudgets,
    measureBundle,
    type MemoryPerfReport,
    type MetricSummary,
    type PopupPerfReport,
} from "./verify/perf";
import {
    type BrowserTarget,
    BrowserTargetSchema,
    type SessionState,
    SessionStateSchema,
    type VerifyResponse,
    VerifyResponseSchema,
} from "./verify/protocol";
import { runSmoke, type SmokeReport, type SmokeStepResult } from "./verify/smoke";

const ROOT = resolve(import.meta.dir, "..");
const EXT_DIR = join(ROOT, ".output", "chrome-mv3");
const FIREFOX_EXT_DIR = join(ROOT, ".output", "firefox-mv3");
const EVIDENCE_DIR = join(ROOT, ".verify-evidence");
const STATE_FILE = join(EVIDENCE_DIR, ".session.json");
const LOG_FILE = join(EVIDENCE_DIR, ".session.log");
const SERVER_PATH = join(import.meta.dir, "verify", "server.ts");

const out = (s: string) => process.stdout.write(s.endsWith("\n") ? s : `${s}\n`);

function formatSiBytes(bytes: number): string {
    const safeBytes = Number.isFinite(bytes) && bytes >= 0 ? bytes : 0;
    const [value, unit] = filesize(safeBytes, {
        base: 10,
        standard: "si",
        round: 2,
        pad: safeBytes >= 1000,
    }).split(" ");
    return `${value} ${unit!.toUpperCase()}`;
}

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

function maybeSaveJson(savePath: string | undefined, payload: unknown, toStderr = false): void {
    if (!savePath) return;
    const dest = resolve(savePath);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, `${JSON.stringify(payload, null, 2)}\n`);
    const msg = `Saved perf report → ${relative(ROOT, dest)}\n`;
    if (toStderr) process.stderr.write(msg);
    else out(msg);
}

const readSession = (): SessionState | null => {
    if (!existsSync(STATE_FILE)) return null;
    try {
        const parsed = SessionStateSchema.safeParse(JSON.parse(readFileSync(STATE_FILE, "utf8")));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
};

function report(data: VerifyResponse): number {
    const errs = data.newIssues ?? [];
    for (const e of errs) out(`  [✗] ${e.source}/${e.level}: ${e.message}`);
    if (data.ready === false)
        out("  [✗] UI did not settle (blank page or persistent loading state)");
    if (data.page?.hasErrorBoundary) out("  [✗] Error boundary rendered");
    return errs.length > 0 || data.ready === false || data.page?.hasErrorBoundary ? 1 : 0;
}

async function call(endpoint: string, payload?: Record<string, unknown>): Promise<VerifyResponse> {
    const s = readSession();
    if (!s) {
        out('INCONCLUSIVE: No active session. Run "bun run verify start" first.');
        process.exit(2);
    }
    try {
        const res = await fetch(`http://127.0.0.1:${s.port}${endpoint}`, {
            method: payload ? "POST" : "GET",
            headers: payload ? { "content-type": "application/json" } : undefined,
            body: payload ? JSON.stringify(payload) : undefined,
        });
        const data = VerifyResponseSchema.parse(await res.json());
        if (!res.ok || data.ok === false) {
            out(`FAIL: ${data.error ?? `HTTP ${res.status}`}`);
            process.exit(1);
        }
        return data;
    } catch (err) {
        out(
            `INCONCLUSIVE: Session unreachable (${err instanceof Error ? err.message : String(err)}). Run "stop" then "start".`,
        );
        process.exit(2);
    }
}

const PositiveIntSchema = z.coerce.number().int().positive();
const NonNegativeIntSchema = z.coerce.number().int().nonnegative();

function parsePositiveIntOption(raw: string): number {
    const parsed = PositiveIntSchema.safeParse(raw);
    if (!parsed.success) {
        throw new InvalidArgumentError(`must be a positive integer (got "${raw}").`);
    }
    return parsed.data;
}

function parseNonNegativeIntOption(raw: string): number {
    const parsed = NonNegativeIntSchema.safeParse(raw);
    if (!parsed.success) {
        throw new InvalidArgumentError(`must be a non-negative integer (got "${raw}").`);
    }
    return parsed.data;
}

function formatSmokeStep(step: SmokeStepResult, nameWidth: number): string {
    const mark = step.passed ? "✓" : "✗";
    const label = step.name.padEnd(nameWidth);
    const ms = `${step.durationMs} ms`.padStart(8);
    const summary = step.passed ? step.detail : (step.error ?? "Failed");
    return `  [${mark}] ${label}  ${ms}  ${summary}`;
}

function printSmokeReport(rep: SmokeReport): void {
    out(`TubeSize Verify Smoke (ext ${rep.extId})`);
    const nameWidth = Math.max(...rep.steps.map((s) => s.name.length), 12);
    for (const step of rep.steps) {
        out(formatSmokeStep(step, nameWidth));
        for (const issue of step.issues) {
            out(`      [✗] ${issue.source}/${issue.level}: ${issue.message}`);
        }
    }
    const passedCount = rep.steps.filter((s) => s.passed).length;
    const totalSeconds = (rep.totalDurationMs / 1000).toFixed(1);
    const status = rep.passed ? "PASS" : "FAIL";
    out(
        `${status}: ${passedCount}/${rep.steps.length} smoke flows passed in ${totalSeconds}s (${rep.issues.length} runtime issue(s)).`,
    );
}

function parseBrowserTargetOption(raw: string): BrowserTarget {
    const parsed = BrowserTargetSchema.safeParse(raw);
    if (!parsed.success) {
        throw new InvalidArgumentError(`must be "chrome" or "firefox" (got "${raw}").`);
    }
    return parsed.data;
}

async function runSmokeCommand(opts: {
    browser: BrowserTarget;
    build: boolean;
    timeoutMs: number;
    json: boolean;
}): Promise<number> {
    const emitInconclusive = (msg: string): number => {
        if (opts.json) process.stderr.write(`${msg}\n`);
        else out(msg);
        return 2;
    };

    const isFirefox = opts.browser === "firefox";
    const extDir = isFirefox ? FIREFOX_EXT_DIR : EXT_DIR;
    const buildCmd = isFirefox ? "build:firefox" : "build";

    if (opts.build) {
        const b = Bun.spawnSync({
            cmd: ["bun", "run", buildCmd],
            cwd: ROOT,
            stdout: opts.json ? "pipe" : "inherit",
            stderr: "inherit",
        });
        if (b.exitCode !== 0) {
            if (opts.json && b.stdout && b.stdout.length > 0) {
                process.stderr.write(b.stdout);
            }
            return 1;
        }
    }

    if (isFirefox) {
        if (!findFirefoxExecutable()) {
            return emitInconclusive(
                'INCONCLUSIVE: Firefox not found (run "bunx playwright-core install firefox" or set FIREFOX_PATH).',
            );
        }
    } else if (!findChromiumExecutable()) {
        return emitInconclusive(
            "INCONCLUSIVE: Chromium not found (set CHROME_PATH or install Playwright Chromium).",
        );
    }

    const manifestPath = join(extDir, "manifest.json");
    if (!existsSync(manifestPath)) {
        return emitInconclusive(
            `INCONCLUSIVE: Missing ${relative(ROOT, manifestPath)} — run "bun run ${buildCmd}" or pass --build.`,
        );
    }

    if (!opts.build && getLatestMtimeMs(join(ROOT, "src")) > getLatestMtimeMs(extDir)) {
        return emitInconclusive(
            `INCONCLUSIVE: Build is STALE — run "bun run ${buildCmd}" or pass --build.`,
        );
    }

    const smokeReport = isFirefox
        ? await runFirefoxSmoke({ extDir, timeoutMs: opts.timeoutMs })
        : await runSmoke({ extDir, timeoutMs: opts.timeoutMs });
    if (opts.json) out(JSON.stringify(smokeReport, null, 2));
    else printSmokeReport(smokeReport);
    return smokeReport.passed ? 0 : 1;
}

function formatLiveCheck(check: LiveCheckResult, nameWidth: number): string {
    const mark = check.status === "passed" ? "✓" : check.status === "inconclusive" ? "!" : "✗";
    const label = check.name.padEnd(nameWidth);
    const ms = `${check.durationMs} ms`.padStart(8);
    const summary = check.status === "passed" ? check.detail : (check.error ?? "Failed");
    return `  [${mark}] ${label}  ${ms}  ${summary}`;
}

function printLiveReport(rep: LiveReport): void {
    out(`TubeSize Verify Live (ext ${rep.extId})`);
    const nameWidth = Math.max(...rep.checks.map((c) => c.name.length), 14);
    for (const check of rep.checks) {
        out(formatLiveCheck(check, nameWidth));
        out(`      ${check.url}`);
        for (const issue of check.issues) {
            out(`      [✗] ${issue.source}/${issue.level}: ${issue.message}`);
        }
    }
    const passedCount = rep.checks.filter((c) => c.status === "passed").length;
    const inconclusiveCount = rep.checks.filter((c) => c.status === "inconclusive").length;
    const totalSeconds = (rep.totalDurationMs / 1000).toFixed(1);
    const status =
        rep.status === "passed" ? "PASS" : rep.status === "inconclusive" ? "INCONCLUSIVE" : "FAIL";
    const extra = inconclusiveCount > 0 ? `, ${inconclusiveCount} inconclusive` : "";
    out(
        `${status}: ${passedCount}/${rep.checks.length} live site checks passed${extra} in ${totalSeconds}s (${rep.issues.length} extension issue(s)).`,
    );
}

async function runLiveCommand(opts: {
    build: boolean;
    timeoutMs: number;
    json: boolean;
    checkNames?: readonly LiveCheckName[];
    customUrl?: string;
}): Promise<number> {
    const emitInconclusive = (msg: string): number => {
        if (opts.json) process.stderr.write(`${msg}\n`);
        else out(msg);
        return 2;
    };

    if (opts.customUrl && !/^https?:\/\//.test(opts.customUrl)) {
        out(`FAIL: --url must be an http:// or https:// URL (got "${opts.customUrl}").`);
        return 1;
    }

    if (opts.build) {
        const b = Bun.spawnSync({
            cmd: ["bun", "run", "build"],
            cwd: ROOT,
            stdout: opts.json ? "pipe" : "inherit",
            stderr: "inherit",
        });
        if (b.exitCode !== 0) {
            if (opts.json && b.stdout && b.stdout.length > 0) {
                process.stderr.write(b.stdout);
            }
            return 1;
        }
    }

    const chrome = findChromiumExecutable();
    if (!chrome) {
        return emitInconclusive(
            "INCONCLUSIVE: Chromium not found (set CHROME_PATH or install Playwright Chromium).",
        );
    }

    const manifestPath = join(EXT_DIR, "manifest.json");
    if (!existsSync(manifestPath)) {
        return emitInconclusive(
            'INCONCLUSIVE: Missing .output/chrome-mv3/manifest.json — run "bun run build" or pass --build.',
        );
    }

    if (!opts.build && getLatestMtimeMs(join(ROOT, "src")) > getLatestMtimeMs(EXT_DIR)) {
        return emitInconclusive(
            'INCONCLUSIVE: Build is STALE — run "bun run build" or pass --build.',
        );
    }

    const liveReport = await runLiveValidation({
        extDir: EXT_DIR,
        timeoutMs: opts.timeoutMs,
        checkNames: opts.checkNames,
        customUrl: opts.customUrl,
    });
    if (opts.json) out(JSON.stringify(liveReport, null, 2));
    else printLiveReport(liveReport);
    return liveReport.status === "passed" ? 0 : liveReport.status === "inconclusive" ? 2 : 1;
}

async function runDoctor(timeoutMs: number, browserTarget: BrowserTarget): Promise<number> {
    const isFirefox = browserTarget === "firefox";
    const extDir = isFirefox ? FIREFOX_EXT_DIR : EXT_DIR;
    const buildCmd = isFirefox ? "build:firefox" : "build";
    const manifestPath = join(extDir, "manifest.json");
    out(`TubeSize Verify Doctor (${isFirefox ? "Firefox" : "Chromium"})`);
    out(`  [✓] bun       v${Bun.version}`);

    if (isFirefox) {
        const ff = findFirefoxExecutable();
        if (!ff) {
            out(
                '  [✗] firefox   Not found (run "bunx playwright-core install firefox" or set FIREFOX_PATH)',
            );
            return 2;
        }
        out(`  [✓] firefox   ${ff}`);
    } else {
        const chrome = findChromiumExecutable();
        if (!chrome) {
            out("  [✗] chromium  Not found (set CHROME_PATH or install Playwright Chromium)");
            return 2;
        }
        out(`  [✓] chromium  ${chrome}`);
    }

    if (!existsSync(manifestPath)) {
        out(`  [✗] build     Missing ${relative(ROOT, manifestPath)} — run "bun run ${buildCmd}"`);
        return 2;
    }
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
        version?: string;
        manifest_version?: number;
    };
    const stale = getLatestMtimeMs(join(ROOT, "src")) > getLatestMtimeMs(extDir);
    out(
        `  [${stale ? "!" : "✓"}] build     MV${manifest.manifest_version ?? "?"} v${manifest.version ?? "?"} (${stale ? `STALE — run bun run ${buildCmd}` : "fresh"})`,
    );

    return await withManagedSession(async (ctl) => {
        if (isFirefox) {
            const session = await launchFirefoxExtension(ctl, extDir, timeoutMs);
            try {
                await session.evalBg(
                    `browser.tabs.create({ url: browser.runtime.getURL("popup.html#/") })`,
                );
                let popupState: Pick<
                    UiReadinessResult,
                    "ready" | "hasErrorBoundary" | "textLength"
                > = {
                    ready: false,
                    hasErrorBoundary: false,
                    textLength: 0,
                };
                const settleDeadline = Date.now() + 6_000;
                while (Date.now() < settleDeadline) {
                    popupState = await session
                        .evalInUrlTarget<UiReadinessResult>(
                            "popup.html",
                            `(${inspectUiReadiness.toString()})()`,
                            6_000,
                        )
                        .catch(() => ({ ready: false, hasErrorBoundary: false, textLength: 0 }));
                    if (
                        popupState.ready ||
                        (popupState.textLength > 0 && popupState.hasErrorBoundary)
                    ) {
                        break;
                    }
                    await Bun.sleep(150);
                }
                const hasErrorBoundary = popupState.textLength > 0 && popupState.hasErrorBoundary;
                if (
                    session.issues.length > 0 ||
                    session.addon.backgroundScriptStatus !== "RUNNING" ||
                    hasErrorBoundary ||
                    !popupState.ready
                ) {
                    out(
                        `  [✗] boot      ${session.issues.map((i) => i.message).join("; ") || (hasErrorBoundary ? "Error boundary rendered" : `bg=${String(session.addon.backgroundScriptStatus)} ready=${String(popupState.ready)}`)}`,
                    );
                    return 1;
                }
                if (stale) {
                    out(`  [!] build is STALE — rebuild before verifying (bun run ${buildCmd})`);
                    return 2;
                }
                out(
                    `  [✓] boot      Firefox MV3 event page RUNNING & popup clean (id: ${session.extId})`,
                );
                return 0;
            } finally {
                await session.close();
            }
        }

        const browser = await launchExtension(ctl, extDir, timeoutMs);
        try {
            await browser.page.goto(`chrome-extension://${browser.extId}/popup.html#/`, {
                waitUntil: "domcontentloaded",
            });
            const ready = await waitForSettle(browser.page, 4000);
            const summary = await readPageSummary(browser.page);
            if (browser.issues.length > 0 || summary.hasErrorBoundary || !ready) {
                out(
                    `  [✗] boot      ${browser.issues.map((i) => i.message).join("; ") || (summary.hasErrorBoundary ? "Error boundary rendered" : "Popup never settled (blank or loading)")}`,
                );
                return 1;
            }
            if (stale) {
                out("  [!] build is STALE — rebuild before verifying (bun run build)");
                return 2;
            }
            out(`  [✓] boot      MV3 worker online & popup clean (id: ${browser.extId})`);
            return 0;
        } finally {
            await browser.close();
        }
    });
}

async function runStop(quiet = false): Promise<number> {
    const s = readSession();
    if (!s) {
        if (!quiet) out("No active session.");
        return 0;
    }
    try {
        await fetch(`http://127.0.0.1:${s.port}/stop`, {
            method: "POST",
            signal: AbortSignal.timeout(5000),
        });
    } catch {
        try {
            process.kill(s.pid, "SIGTERM");
        } catch {
            // Process already exited.
        }
    }
    const isAlive = () => {
        try {
            process.kill(s.pid, 0);
            return true;
        } catch {
            return false;
        }
    };
    const deadline = Date.now() + 10_000;
    while (isAlive() && Date.now() < deadline) await Bun.sleep(100);
    if (isAlive()) {
        try {
            process.kill(s.pid, "SIGKILL");
        } catch {
            // Process exited before SIGKILL.
        }
        await Bun.sleep(200);
    }
    if (readSession()?.pid === s.pid) rmSync(STATE_FILE, { force: true });
    if (s.profileDir.includes("ts-verify-") && existsSync(s.profileDir))
        rmSync(s.profileDir, { recursive: true, force: true });
    if (!quiet) out(`Stopped session (pid ${s.pid}).`);
    return 0;
}

interface LocatorOpts {
    role?: string;
    name?: string;
    label?: string;
    text?: string;
    selector?: string;
    exact?: boolean;
    nth?: number;
}

function addLocatorOptions(cmd: Command): Command {
    return cmd
        .option("--role <role>", "ARIA role locator")
        .option("--name <name>", "Accessible name (paired with --role)")
        .option("--label <label>", "Form label locator")
        .option("--text <text>", "Text content locator")
        .option("--selector <css>", "CSS selector locator")
        .option("--exact", "Require exact text/label/name match", false)
        .option("--nth <n>", "0-based match index", parseNonNegativeIntOption);
}

function toLocatorPayload(opts: LocatorOpts): Record<string, unknown> {
    return {
        role: opts.role,
        name: opts.name,
        label: opts.label,
        text: opts.text,
        selector: opts.selector,
        exact: Boolean(opts.exact),
        nth: opts.nth,
    };
}

async function main(): Promise<number> {
    let exitCode = 0;

    const program = new Command();
    program
        .name("bun run verify")
        .description("TubeSize Verification CLI (Playwright)")
        .showHelpAfterError()
        .addHelpText(
            "after",
            "\nExit codes: 0 verified | 1 failed | 2 inconclusive (missing Chromium, build, or active session)",
        );

    program
        .command("doctor")
        .description("Health check: Bun, browser, build freshness, MV3 boot")
        .option(
            "--browser <browser>",
            "Target browser (chrome|firefox)",
            parseBrowserTargetOption,
            "chrome",
        )
        .option("--timeout <ms>", "Launch timeout in ms", parsePositiveIntOption, 30_000)
        .action(async (opts: { browser: BrowserTarget; timeout: number }) => {
            exitCode = await runDoctor(opts.timeout, opts.browser);
        });

    program
        .command("smoke")
        .description(
            "End-to-end offline runtime smoke suite (7 flows on Chrome, 5 on Firefox MV3 via RDP)",
        )
        .option(
            "--browser <browser>",
            "Target browser (chrome|firefox)",
            parseBrowserTargetOption,
            "chrome",
        )
        .option("--build", "Rebuild extension before running", false)
        .option("--timeout <ms>", "Launch timeout in ms", parsePositiveIntOption, 30_000)
        .option("--json", "Emit JSON report", false)
        .action(
            async (opts: {
                browser: BrowserTarget;
                build: boolean;
                timeout: number;
                json: boolean;
            }) => {
                exitCode = await runSmokeCommand({
                    browser: opts.browser,
                    build: opts.build,
                    timeoutMs: opts.timeout,
                    json: opts.json,
                });
            },
        );

    program
        .command("live [checks...]")
        .description(
            `Validate TubeSize features on real public websites (${LIVE_CHECK_NAMES.join(" | ")})`,
        )
        .option("--url <url>", "Custom public https:// URL to validate")
        .option("--build", "Rebuild extension before running", false)
        .option("--timeout <ms>", "Launch timeout in ms", parsePositiveIntOption, 30_000)
        .option("--json", "Emit JSON report", false)
        .action(
            async (
                checks: string[],
                opts: { url?: string; build: boolean; timeout: number; json: boolean },
            ) => {
                if (opts.url && checks.length > 0) {
                    out("FAIL: Pass either --url <https://...> or named live checks, not both.");
                    exitCode = 1;
                    return;
                }
                let checkNames: LiveCheckName[] | undefined;
                if (checks.length > 0) {
                    const invalid = checks.filter((name) => !isLiveCheckName(name));
                    if (invalid.length > 0) {
                        out(
                            `FAIL: Unknown live check(s): ${invalid.join(", ")}. Available: ${LIVE_CHECK_NAMES.join(", ")}`,
                        );
                        exitCode = 1;
                        return;
                    }
                    checkNames = [...new Set(checks)] as LiveCheckName[];
                }
                exitCode = await runLiveCommand({
                    build: opts.build,
                    timeoutMs: opts.timeout,
                    json: opts.json,
                    checkNames,
                    customUrl: opts.url,
                });
            },
        );

    program
        .command("start")
        .description("Launch isolated Playwright session")
        .option("--target <target>", "Initial target page/route", "daily")
        .option("--seed <mode>", "Seed mode (full|heavy|empty)", "full")
        .option("--lang <lang>", "Initial UI language (en|ar)", "en")
        .option("--prev-version <version>", "Seed lastSeenVersion for changelog testing")
        .option("--build", "Rebuild extension before starting", false)
        .option("--timeout <ms>", "Startup timeout in ms", parsePositiveIntOption, 40_000)
        .action(
            async (opts: {
                target: string;
                seed: string;
                lang: string;
                prevVersion?: string;
                build: boolean;
                timeout: number;
            }) => {
                const startTimeoutMs = opts.timeout;
                if (opts.build) {
                    const b = Bun.spawnSync({
                        cmd: ["bun", "run", "build"],
                        cwd: ROOT,
                        stdout: "inherit",
                        stderr: "inherit",
                    });
                    if (b.exitCode !== 0) {
                        exitCode = 1;
                        return;
                    }
                } else if (!existsSync(join(EXT_DIR, "manifest.json"))) {
                    out(
                        'INCONCLUSIVE: Missing .output/chrome-mv3. Run "bun run build" or pass --build.',
                    );
                    exitCode = 2;
                    return;
                }
                if (!findChromiumExecutable()) {
                    out("INCONCLUSIVE: Chromium not found.");
                    exitCode = 2;
                    return;
                }
                await runStop(true);
                mkdirSync(EVIDENCE_DIR, { recursive: true });
                const fd = openSync(LOG_FILE, "w");
                const serverArgs = [
                    SERVER_PATH,
                    "--ext-dir",
                    EXT_DIR,
                    "--state-file",
                    STATE_FILE,
                    "--seed",
                    opts.seed,
                    "--lang",
                    opts.lang,
                    "--target",
                    opts.target,
                    "--timeout",
                    String(startTimeoutMs),
                    ...(opts.prevVersion ? ["--prev-version", opts.prevVersion] : []),
                ];
                const child = spawn(process.execPath, serverArgs, {
                    cwd: ROOT,
                    detached: true,
                    stdio: ["ignore", fd, fd],
                });
                child.on("error", (err) => {
                    console.error(`Failed to start verify server: ${err.message}`);
                });
                child.unref();
                closeSync(fd);

                const deadline = Date.now() + startTimeoutMs;
                while (Date.now() < deadline) {
                    const s = readSession();
                    if (s) {
                        const res = await fetch(`http://127.0.0.1:${s.port}/health`, {
                            signal: AbortSignal.timeout(2000),
                        }).catch(() => null);
                        if (res?.ok) {
                            const data = VerifyResponseSchema.parse(await res.json());
                            const failed =
                                (data.issueCount ?? 0) > 0 ||
                                data.ready === false ||
                                data.page?.hasErrorBoundary;
                            out(
                                `Session ${failed ? "STARTED WITH ERRORS" : "READY"} (pid ${s.pid}, ext ${s.extId}) → ${data.page?.url} (dir=${data.page?.dir}, errors=${data.issueCount}, ready=${data.ready})`,
                            );
                            if (failed) out('  Run "bun run verify state" for details.');
                            exitCode = failed ? 1 : 0;
                            return;
                        }
                    }
                    await Bun.sleep(150);
                }
                out(
                    `FAIL: Session timed out.\n${existsSync(LOG_FILE) ? readFileSync(LOG_FILE, "utf8").slice(-600) : ""}`,
                );
                exitCode = 1;
            },
        );

    program
        .command("stop")
        .description("Close active session & delete temp profile (keeps .verify-evidence/)")
        .action(async () => {
            exitCode = await runStop();
        });

    program
        .command("status")
        .description("Check active session URL, surface, dir, and error count")
        .action(async () => {
            const data = await call("/health");
            out(
                `RUNNING (pid ${data.pid}, surface=${data.surface}) → ${data.page?.url} (dir=${data.page?.dir}, errors=${data.issueCount})`,
            );
            exitCode = 0;
        });

    program
        .command("goto <target>")
        .description(
            "Navigate (popup|settings|daily|sites|today|week|month|lifetime|date:*|platform:*|site:*|fixture:*|URL)",
        )
        .action(async (target: string) => {
            const data = await call("/goto", { target });
            out(
                `→ ${data.page?.url} (dir=${data.page?.dir}, newErrors=${(data.newIssues as RuntimeIssue[]).length})`,
            );
            exitCode = report(data);
        });

    program
        .command("popup [action]")
        .description("Open or close the real toolbar popup targeting the active tab")
        .action(async (action = "open") => {
            if (action !== "open" && action !== "close") {
                out("Usage: bun run verify popup [open|close]");
                exitCode = 1;
                return;
            }
            const data = await call("/popup", { action });
            out(
                `Popup ${action} (${data.surface}) → ${data.page?.url} (dir=${data.page?.dir}, newErrors=${(data.newIssues as RuntimeIssue[]).length})`,
            );
            exitCode = report(data);
        });

    program
        .command("snapshot [file]")
        .description("Print ARIA tree (optionally scoped or saved to a file)")
        .option("--selector <css>", "Scope ARIA snapshot to a CSS selector")
        .option("-q, --quiet", "Suppress stdout tree when saving to a file", false)
        .action(async (file: string | undefined, opts: { selector?: string; quiet: boolean }) => {
            const data = await call("/snapshot", { selector: opts.selector });
            const aria = data.aria ?? "";
            if (file) {
                const dest = resolve(file);
                mkdirSync(dirname(dest), { recursive: true });
                const content = `${aria}\n`;
                writeFileSync(dest, content);
                let lines = aria ? 1 : 0;
                for (let idx = aria.indexOf("\n"); idx !== -1; idx = aria.indexOf("\n", idx + 1)) {
                    lines += 1;
                }
                const bytes = Buffer.byteLength(content, "utf8");
                out(`# Saved → ${relative(ROOT, dest)} (${lines} lines, ${bytes} B)`);
                if (opts.quiet) {
                    exitCode = 0;
                    return;
                }
            }
            const scope = opts.selector ? ` selector=${opts.selector}` : "";
            out(
                `# ${data.page?.url} (surface=${data.surface}, dir=${data.page?.dir}${scope})\n${aria}`,
            );
            exitCode = 0;
        });

    addLocatorOptions(program.command("click").description("Click an element")).action(
        async (opts: LocatorOpts) => {
            const data = await call("/click", toLocatorPayload(opts));
            const errs = (data.newIssues as RuntimeIssue[]) ?? [];
            out(
                `Clicked → ${data.page?.url} (surface=${data.surface}, dir=${data.page?.dir}, newErrors=${errs.length})`,
            );
            exitCode = report(data);
        },
    );

    addLocatorOptions(
        program.command("hover").description("Hover an element (e.g. tooltips, chart bars)"),
    ).action(async (opts: LocatorOpts) => {
        const data = await call("/hover", toLocatorPayload(opts));
        const errs = (data.newIssues as RuntimeIssue[]) ?? [];
        out(
            `Hovered → ${data.page?.url} (surface=${data.surface}, dir=${data.page?.dir}, newErrors=${errs.length})`,
        );
        exitCode = report(data);
    });

    addLocatorOptions(
        program
            .command("fill")
            .description("Fill an input element")
            .requiredOption("--value <text>", "Text value to fill"),
    ).action(async (opts: LocatorOpts & { value: string }) => {
        const data = await call("/fill", {
            ...toLocatorPayload(opts),
            value: opts.value,
        });
        const errs = (data.newIssues as RuntimeIssue[]) ?? [];
        out(
            `Filled → ${data.page?.url} (surface=${data.surface}, dir=${data.page?.dir}, newErrors=${errs.length})`,
        );
        exitCode = report(data);
    });

    program
        .command("press <key>")
        .description("Press a keyboard key N times (Enter, Escape, ArrowRight, ...)")
        .option("--repeat <n>", "Number of key presses", parsePositiveIntOption, 1)
        .action(async (key: string, opts: { repeat: number }) => {
            const data = await call("/press", { key, repeat: opts.repeat });
            const errs = (data.newIssues as RuntimeIssue[]) ?? [];
            out(
                `Pressed ${key}${opts.repeat > 1 ? ` x${opts.repeat}` : ""} → ${data.page?.url} (newErrors=${errs.length})`,
            );
            exitCode = report(data);
        });

    addLocatorOptions(
        program
            .command("wait")
            .description("Sleep up to 15s and/or wait for a locator")
            .option("--ms <n>", "Milliseconds to sleep", parseNonNegativeIntOption)
            .option("--gone", "Wait for locator to become hidden/detached", false)
            .option("--timeout <ms>", "Locator wait timeout in ms", parsePositiveIntOption),
    ).action(async (opts: LocatorOpts & { ms?: number; gone: boolean; timeout?: number }) => {
        const data = await call("/wait", {
            ms: opts.ms,
            gone: opts.gone,
            timeoutMs: opts.timeout,
            ...toLocatorPayload(opts),
        });
        const errs = (data.newIssues as RuntimeIssue[]) ?? [];
        out(`Waited → ${data.page?.url} (surface=${data.surface}, newErrors=${errs.length})`);
        exitCode = report(data);
    });

    addLocatorOptions(
        program
            .command("upload <file>")
            .description("Click a file-chooser trigger and upload a local file"),
    ).action(async (file: string, opts: LocatorOpts) => {
        const absFile = resolve(file);
        if (!existsSync(absFile)) {
            out(`FAIL: File not found: ${absFile}`);
            exitCode = 1;
            return;
        }
        const data = await call("/upload", {
            file: absFile,
            ...toLocatorPayload(opts),
        });
        const errs = (data.newIssues as RuntimeIssue[]) ?? [];
        out(
            `Uploaded ${relative(ROOT, absFile)} → ${data.page?.url} (dir=${data.page?.dir}, newErrors=${errs.length})`,
        );
        exitCode = report(data);
    });

    addLocatorOptions(
        program.command("download [out]").description("Click a download trigger and save the file"),
    ).action(async (outPath: string | undefined, opts: LocatorOpts) => {
        const dest = outPath ? resolve(outPath) : undefined;
        const data = await call("/download", {
            path: dest,
            outDir: EVIDENCE_DIR,
            ...toLocatorPayload(opts),
        });
        const errs = (data.newIssues as RuntimeIssue[]) ?? [];
        out(
            `Downloaded ${data.suggestedFilename ?? ""} (${String(data.bytes ?? 0)} B) → ${relative(ROOT, data.path ?? "")} (newErrors=${errs.length})`,
        );
        exitCode = report(data);
    });

    program
        .command("reload")
        .description("Reload current page and wait for UI settle")
        .action(async () => {
            const data = await call("/reload", {});
            out(
                `Reloaded → ${data.page?.url} (dir=${data.page?.dir}, newErrors=${(data.newIssues as RuntimeIssue[]).length})`,
            );
            exitCode = report(data);
        });

    program
        .command("seed [mode]")
        .description("Re-seed IndexedDB (full|heavy|empty) and reload extension pages")
        .option("--lang <lang>", "Update UI language (en|ar)")
        .action(async (rawMode: string | undefined, opts: { lang?: string }) => {
            const mode = rawMode === "empty" ? "empty" : rawMode === "heavy" ? "heavy" : "full";
            const data = await call("/seed", {
                mode,
                lang: opts.lang,
            });
            out(
                `Seeded (${mode}): ${data.db?.siteUsageDays} days, ${data.db?.videoMetaCount} videos → ${data.page?.url}`,
            );
            exitCode = report(data);
        });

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
                            exitCode = 2;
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
                        exitCode = budgets.passed ? 0 : 1;
                        return;
                    }
                    if (!bundleReport.chrome && !bundleReport.firefox) {
                        out(
                            'INCONCLUSIVE: No build found under .output/. Run "bun run build" first.',
                        );
                        exitCode = 2;
                        return;
                    }
                    if (opts.json) out(JSON.stringify(bundleReport, null, 2));
                    else printBundlePerf(bundleReport);
                    maybeSaveJson(opts.save, bundleReport, opts.json);
                    exitCode = 0;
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
                    exitCode = report(data);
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
                    exitCode = report(data);
                    return;
                }

                if (sub === "memory") {
                    const data = await call("/perf/memory", {});
                    const perfReport = data.report as MemoryPerfReport;
                    if (opts.json) out(JSON.stringify(perfReport, null, 2));
                    else printMemoryPerf(perfReport);
                    maybeSaveJson(opts.save, perfReport, opts.json);
                    exitCode = report(data);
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
                    exitCode = report({ newIssues: allIssues });
                    return;
                }

                out(
                    `Unknown perf subcommand "${sub}". Use: bundle | popup | dashboard | memory | all`,
                );
                exitCode = 1;
            },
        );

    program
        .command("state")
        .description("Inspect URL, surface, badge, IndexedDB counts, chrome.storage & errors")
        .option("--json", "Emit JSON state", false)
        .action(async (opts: { json: boolean }) => {
            const data = await call("/state", {});
            if (opts.json) {
                out(JSON.stringify(data, null, 2));
                const errs = (data.issues as RuntimeIssue[]) ?? [];
                exitCode = errs.length > 0 || data.page?.hasErrorBoundary ? 1 : 0;
                return;
            }
            const errs = (data.issues as RuntimeIssue[]) ?? [];
            out(
                `URL:     ${data.page?.url}\nSurface: ${data.surface}\nDir:     ${data.page?.dir}  Heading: ${data.page?.heading ?? "(none)"}`,
            );
            if (data.badge) {
                const color = Array.isArray(data.badge.color)
                    ? `rgba(${data.badge.color.join(",")})`
                    : "";
                out(`Badge:   ${JSON.stringify(data.badge.text ?? "")} ${color}`.trimEnd());
            }
            if (data.db) {
                out(
                    `DB:      ${data.db.siteUsageDays} days, ${data.db.videoMetaCount} videos, ${formatSiBytes(data.db.totalBytes ?? 0)}`,
                );
                const todayUsage = data.db.todayUsage;
                if (todayUsage && Object.keys(todayUsage).length > 0) {
                    const summary = Object.entries(todayUsage)
                        .map(([k, v]) => `${k}=${v}`)
                        .join(", ");
                    out(`Today:   ${summary}`);
                }
                const todayWatch = data.db.todayWatchHistory;
                if (todayWatch && Object.keys(todayWatch).length > 0) {
                    const summary = Object.entries(todayWatch)
                        .map(([k, v]) => `${k}=${v}`)
                        .join(", ");
                    out(`Watch:   ${summary}`);
                }
            }
            if (data.storageSync) out(`Sync:    ${JSON.stringify(data.storageSync)}`);
            if (data.storageLocal) out(`Local:   ${JSON.stringify(data.storageLocal)}`);
            out(`Errors:  ${errs.length}`);
            for (const e of errs) out(`  [✗] ${e.source}/${e.level}: ${e.message}`);
            exitCode = errs.length > 0 || data.page?.hasErrorBoundary ? 1 : 0;
        });

    program
        .command("screenshot [path]")
        .description("Capture 2x PNG screenshot (default: .verify-evidence/<timestamp>.png)")
        .action(async (outPath: string | undefined) => {
            const stamp = new Date()
                .toISOString()
                .replaceAll(":", "-")
                .replace(/\.\d+Z$/, "Z");
            const dest = outPath ? resolve(outPath) : join(EVIDENCE_DIR, `${stamp}.png`);
            await call("/screenshot", { path: dest });
            out(`Screenshot → ${relative(ROOT, dest)}`);
            exitCode = 0;
        });

    if (process.argv.length <= 2) {
        program.outputHelp();
        return 0;
    }

    await program.parseAsync(process.argv);
    return exitCode;
}

main()
    .then((c) => process.exit(c))
    .catch((err) => {
        process.stderr.write(`verify error: ${err instanceof Error ? err.message : String(err)}\n`);
        process.exit(1);
    });
