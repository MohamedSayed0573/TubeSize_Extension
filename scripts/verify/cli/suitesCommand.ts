import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect } from "@playwright/test";
import type { Command } from "commander";

import {
    getFreePort,
    inspectUiReadiness,
    launchExtension,
    readPageSummary,
    type UiReadinessResult,
    waitForSettle,
    withManagedSession,
} from "../browser";
import { launchFirefoxExtension } from "../firefox/browser";
import { FIXTURE_PORT_ENV } from "../fixturePort";
import {
    defaultMaxDataMb,
    LIVE_CHECK_NAMES,
    type LiveCheckName,
    type LiveCheckResult,
    type LiveReport,
    resolveLiveCheckNames,
    runLiveValidation,
} from "../live";
import type { BrowserTarget } from "../protocol";
import { ensureVerifyPrereqs } from "./preflight";
import {
    formatSiBytes,
    out,
    parseBrowserTargetOption,
    parsePositiveIntOption,
    ROOT,
    type SetExitCode,
} from "./shared";

export function buildSmokePlaywrightArgs(opts: {
    playwrightBin: string;
    browser: BrowserTarget;
    json: boolean;
    grep?: string;
}): string[] {
    const project = opts.browser === "firefox" ? "firefox" : "chromium";
    // Run Playwright Test on Bun: `--bun` overrides the CLI's `#!/usr/bin/env node` shebang.
    const args = [process.execPath, "--bun", opts.playwrightBin, "test", `--project=${project}`];
    if (opts.json) args.push("--reporter=json");
    const trimmedGrep = opts.grep?.trim();
    if (trimmedGrep) args.push("--grep", trimmedGrep);
    return args;
}

async function runSmokeCommand(opts: {
    browser: BrowserTarget;
    build: boolean;
    timeoutMs: number;
    json: boolean;
    grep?: string;
}): Promise<number> {
    const isFirefox = opts.browser === "firefox";
    const preflight = ensureVerifyPrereqs({
        browser: opts.browser,
        build: opts.build,
        checkStale: true,
        json: opts.json,
    });
    if (!preflight.ok) return preflight.exitCode;
    const { extDir } = preflight;

    const fixturePort = await getFreePort();
    const playwrightBin = join(ROOT, "node_modules", ".bin", "playwright");
    const args = buildSmokePlaywrightArgs({
        playwrightBin,
        browser: opts.browser,
        json: opts.json,
        grep: opts.grep,
    });

    const run = Bun.spawnSync({
        cmd: args,
        cwd: ROOT,
        env: {
            ...process.env,
            [FIXTURE_PORT_ENV]: String(fixturePort),
            TUBESIZE_LAUNCH_TIMEOUT_MS: String(opts.timeoutMs),
            ...(isFirefox
                ? { TUBESIZE_FIREFOX_EXT_DIR: extDir }
                : { TUBESIZE_CHROME_EXT_DIR: extDir }),
        },
        stdout: "inherit",
        stderr: "inherit",
    });
    return run.exitCode === 0 ? 0 : 1;
}

function formatLiveCheck(check: LiveCheckResult, nameWidth: number): string {
    const mark = check.status === "passed" ? "✓" : check.status === "inconclusive" ? "!" : "✗";
    const label = check.name.padEnd(nameWidth);
    const ms = `${check.durationMs} ms`.padStart(8);
    const summary = check.status === "passed" ? check.detail : (check.error ?? "Failed");
    const data = formatSiBytes(check.dataBytes).padStart(9);
    return `  [${mark}] ${label}  ${ms}  ${data}  ${summary}`;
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
        `${status}: ${passedCount}/${rep.checks.length} live site checks passed${extra} in ${totalSeconds}s, ${formatSiBytes(rep.totalDataBytes)} downloaded (${rep.issues.length} extension issue(s)).`,
    );
}

async function runLiveCommand(opts: {
    build: boolean;
    timeoutMs: number;
    json: boolean;
    checkNames?: readonly LiveCheckName[];
    customUrl?: string;
    maxDataMb?: number;
}): Promise<number> {
    if (opts.customUrl && !/^https?:\/\//.test(opts.customUrl)) {
        out(`FAIL: --url must be an http:// or https:// URL (got "${opts.customUrl}").`);
        return 1;
    }

    const preflight = ensureVerifyPrereqs({
        browser: "chrome",
        build: opts.build,
        checkStale: true,
        json: opts.json,
    });
    if (!preflight.ok) return preflight.exitCode;

    const liveReport = await runLiveValidation({
        extDir: preflight.extDir,
        timeoutMs: opts.timeoutMs,
        checkNames: opts.checkNames,
        customUrl: opts.customUrl,
        maxDataMb: opts.maxDataMb ?? defaultMaxDataMb(opts.checkNames),
    });
    if (opts.json) out(JSON.stringify(liveReport, null, 2));
    else printLiveReport(liveReport);
    return liveReport.status === "passed" ? 0 : liveReport.status === "inconclusive" ? 2 : 1;
}

async function runDoctor(timeoutMs: number, browserTarget: BrowserTarget): Promise<number> {
    const isFirefox = browserTarget === "firefox";
    out(`TubeSize Verify Doctor (${isFirefox ? "Firefox" : "Chromium"})`);
    out(`  [✓] bun       v${Bun.version}`);

    const preflight = ensureVerifyPrereqs({
        browser: browserTarget,
        build: false,
        checkStale: false,
    });
    if (!preflight.ok) return preflight.exitCode;
    const { extDir, buildCmd, executablePath, manifestPath, stale } = preflight;

    out(`  [✓] ${isFirefox ? "firefox  " : "chromium "} ${executablePath}`);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
        version?: string;
        manifest_version?: number;
    };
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
                try {
                    await expect
                        .poll(
                            async () => {
                                popupState = await session
                                    .evalInUrlTarget<UiReadinessResult>(
                                        "popup.html",
                                        `(${inspectUiReadiness.toString()})()`,
                                        6_000,
                                    )
                                    .catch(() => ({
                                        ready: false,
                                        hasErrorBoundary: false,
                                        textLength: 0,
                                    }));
                                return (
                                    popupState.ready ||
                                    (popupState.textLength > 0 && popupState.hasErrorBoundary)
                                );
                            },
                            { timeout: 6_000, intervals: [150] },
                        )
                        .toBe(true);
                } catch {
                    // Timed out; handled below using latest popupState.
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
            "End-to-end offline runtime smoke suite via Playwright Test (10 flows on Chrome, 5 on Firefox MV3 via RDP)",
        )
        .option(
            "--browser <browser>",
            "Target browser (chrome|firefox)",
            parseBrowserTargetOption,
            "chrome",
        )
        .option("--build", "Rebuild extension before running", false)
        .option(
            "-g, --grep <pattern>",
            "Only run smoke tests matching this Playwright test title pattern",
        )
        .option("--timeout <ms>", "Launch timeout in ms", parsePositiveIntOption, 30_000)
        .option("--json", "Emit JSON report", false)
        .action(
            async (opts: {
                browser: BrowserTarget;
                build: boolean;
                grep?: string;
                timeout: number;
                json: boolean;
            }) => {
                setExitCode(
                    await runSmokeCommand({
                        browser: opts.browser,
                        build: opts.build,
                        grep: opts.grep,
                        timeoutMs: opts.timeout,
                        json: opts.json,
                    }),
                );
            },
        );

    program
        .command("live [checks...]")
        .description(
            `Validate TubeSize features on real public websites (${LIVE_CHECK_NAMES.join(" | ")}; "youtube" runs every youtube-* check)`,
        )
        .option("--url <url>", "Custom public https:// URL to validate")
        .option("--build", "Rebuild extension before running", false)
        .option("--timeout <ms>", "Launch timeout in ms", parsePositiveIntOption, 30_000)
        .option("--json", "Emit JSON report", false)
        .option(
            "--max-data <mb>",
            "Stop once the browser has downloaded this many MB (default: 60 when only YouTube checks run, otherwise unlimited). Embedded players and the extension's own requests count once each finishes, so a run can go slightly over",
            parsePositiveIntOption,
        )
        .action(
            async (
                checks: string[],
                opts: {
                    url?: string;
                    build: boolean;
                    timeout: number;
                    json: boolean;
                    maxData?: number;
                },
            ) => {
                if (opts.url && checks.length > 0) {
                    out("FAIL: Pass either --url <https://...> or named live checks, not both.");
                    setExitCode(1);
                    return;
                }
                let checkNames: LiveCheckName[] | undefined;
                if (checks.length > 0) {
                    const { names, unknown } = resolveLiveCheckNames(checks);
                    if (unknown.length > 0) {
                        out(
                            `FAIL: Unknown live check(s): ${unknown.join(", ")}. Available: youtube, ${LIVE_CHECK_NAMES.join(", ")}`,
                        );
                        setExitCode(1);
                        return;
                    }
                    checkNames = names;
                }
                setExitCode(
                    await runLiveCommand({
                        build: opts.build,
                        timeoutMs: opts.timeout,
                        json: opts.json,
                        checkNames,
                        customUrl: opts.url,
                        maxDataMb: opts.maxData,
                    }),
                );
            },
        );
}
