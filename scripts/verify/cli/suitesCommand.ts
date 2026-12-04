import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import type { Command } from "commander";

import {
    findChromiumExecutable,
    getLatestMtimeMs,
    inspectUiReadiness,
    launchExtension,
    readPageSummary,
    type UiReadinessResult,
    waitForSettle,
    withManagedSession,
} from "../browser";
import { findFirefoxExecutable, launchFirefoxExtension } from "../firefox/browser";
import { runFirefoxSmoke } from "../firefox/smoke";
import {
    isLiveCheckName,
    LIVE_CHECK_NAMES,
    type LiveCheckName,
    type LiveCheckResult,
    type LiveReport,
    runLiveValidation,
} from "../live";
import type { BrowserTarget } from "../protocol";
import { runSmoke, type SmokeReport, type SmokeStepResult } from "../smoke";
import {
    EXT_DIR,
    FIREFOX_EXT_DIR,
    out,
    parseBrowserTargetOption,
    parsePositiveIntOption,
    ROOT,
    type SetExitCode,
} from "./shared";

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

export function registerSuitesCommands(program: Command, setExitCode: SetExitCode): void {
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
            setExitCode(await runDoctor(opts.timeout, opts.browser));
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
                setExitCode(
                    await runSmokeCommand({
                        browser: opts.browser,
                        build: opts.build,
                        timeoutMs: opts.timeout,
                        json: opts.json,
                    }),
                );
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
                    setExitCode(1);
                    return;
                }
                let checkNames: LiveCheckName[] | undefined;
                if (checks.length > 0) {
                    const invalid = checks.filter((name) => !isLiveCheckName(name));
                    if (invalid.length > 0) {
                        out(
                            `FAIL: Unknown live check(s): ${invalid.join(", ")}. Available: ${LIVE_CHECK_NAMES.join(", ")}`,
                        );
                        setExitCode(1);
                        return;
                    }
                    checkNames = [...new Set(checks)] as LiveCheckName[];
                }
                setExitCode(
                    await runLiveCommand({
                        build: opts.build,
                        timeoutMs: opts.timeout,
                        json: opts.json,
                        checkNames,
                        customUrl: opts.url,
                    }),
                );
            },
        );
}
