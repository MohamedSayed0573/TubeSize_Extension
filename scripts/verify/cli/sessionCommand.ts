import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import type { Command } from "commander";

import { type RuntimeIssue } from "../browser";
import { VerifyResponseSchema } from "../protocol";
import { ensureVerifyPrereqs } from "./preflight";
import {
    addLocatorOptions,
    call,
    EVIDENCE_DIR,
    EXT_DIR,
    formatSiBytes,
    type LocatorOpts,
    LOG_FILE,
    out,
    parseNonNegativeIntOption,
    parsePositiveIntOption,
    readSession,
    report,
    ROOT,
    runStop,
    SERVER_PATH,
    type SetExitCode,
    STATE_FILE,
    toLocatorPayload,
} from "./shared";

export function registerSessionCommands(program: Command, setExitCode: SetExitCode): void {
    program
        .command("start")
        .description("Launch isolated Playwright session (auto-stops any prior session)")
        .option(
            "--target <target>",
            "Initial tab route (--target popup opens a tab; use 'popup open' for toolbar popup)",
            "daily",
        )
        .option("--seed <mode>", "Seed mode (full|heavy|empty)", "full")
        .option("--lang <lang>", "Initial UI language (en|ar)", "en")
        .option("--prev-version <version>", "Seed lastSeenVersion for changelog testing")
        .option("--build", "Rebuild extension and restart session", false)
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
                const preflight = ensureVerifyPrereqs({
                    browser: "chrome",
                    build: opts.build,
                    checkStale: false,
                });
                if (!preflight.ok) {
                    setExitCode(preflight.exitCode);
                    return;
                }
                if (preflight.stale) {
                    out(
                        `Warning: Build is STALE — run "bun run ${preflight.buildCmd}" or pass --build.`,
                    );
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
                            setExitCode(failed ? 1 : 0);
                            return;
                        }
                    }
                    await Bun.sleep(150);
                }
                out(
                    `FAIL: Session timed out.\n${existsSync(LOG_FILE) ? readFileSync(LOG_FILE, "utf8").slice(-600) : ""}`,
                );
                setExitCode(1);
            },
        );

    program
        .command("stop")
        .description("Close active session & delete temp profile (keeps .verify-evidence/)")
        .action(async () => {
            setExitCode(await runStop());
        });

    program
        .command("status")
        .description("Check active session URL, surface, dir, and error count")
        .action(async () => {
            const data = await call("/health");
            out(
                `RUNNING (pid ${data.pid}, surface=${data.surface}) → ${data.page?.url} (dir=${data.page?.dir}, errors=${data.issueCount})`,
            );
            setExitCode(0);
        });

    program
        .command("goto <target>")
        .description(
            "Navigate main tab & close popup (popup|settings|daily|sites|today|week|month|lifetime|date:*|platform:*|site:*|fixture:*|URL)",
        )
        .action(async (target: string) => {
            const data = await call("/goto", { target });
            out(
                `→ ${data.page?.url} (dir=${data.page?.dir}, newErrors=${(data.newIssues as RuntimeIssue[]).length})`,
            );
            setExitCode(report(data));
        });

    program
        .command("popup [action]")
        .description("Open or close the real toolbar popup targeting the active tab")
        .action(async (action = "open") => {
            if (action !== "open" && action !== "close") {
                out("Usage: bun run verify popup [open|close]");
                setExitCode(1);
                return;
            }
            const data = await call("/popup", { action });
            out(
                `Popup ${action} (${data.surface}) → ${data.page?.url} (dir=${data.page?.dir}, newErrors=${(data.newIssues as RuntimeIssue[]).length})`,
            );
            setExitCode(report(data));
        });

    program
        .command("snapshot [file]")
        .description("Print ARIA tree (optionally scoped or saved to a file)")
        .option("--selector <css>", "Scope ARIA snapshot to a CSS selector")
        .option("--frame <target>", "Target iframe by 0-based index or URL/name substring")
        .option("-q, --quiet", "Suppress stdout tree when saving to a file", false)
        .action(
            async (
                file: string | undefined,
                opts: { selector?: string; frame?: string; quiet: boolean },
            ) => {
                const data = await call("/snapshot", {
                    selector: opts.selector,
                    frame: opts.frame,
                });
                const aria = data.aria ?? "";
                if (file) {
                    const dest = resolve(file);
                    mkdirSync(dirname(dest), { recursive: true });
                    const content = `${aria}\n`;
                    writeFileSync(dest, content);
                    let lines = aria ? 1 : 0;
                    for (
                        let idx = aria.indexOf("\n");
                        idx !== -1;
                        idx = aria.indexOf("\n", idx + 1)
                    ) {
                        lines += 1;
                    }
                    const bytes = Buffer.byteLength(content, "utf8");
                    out(`# Saved → ${relative(ROOT, dest)} (${lines} lines, ${bytes} B)`);
                    if (opts.quiet) {
                        setExitCode(0);
                        return;
                    }
                }
                const frameScope = opts.frame ? ` frame=${data.frameUrl ?? opts.frame}` : "";
                const selectorScope = opts.selector ? ` selector=${opts.selector}` : "";
                const scope = `${frameScope}${selectorScope}`;
                out(
                    `# ${data.page?.url} (surface=${data.surface}, dir=${data.page?.dir}${scope})\n${aria}`,
                );
                setExitCode(0);
            },
        );

    addLocatorOptions(program.command("click").description("Click an element")).action(
        async (opts: LocatorOpts) => {
            const data = await call("/click", toLocatorPayload(opts));
            const errs = (data.newIssues as RuntimeIssue[]) ?? [];
            out(
                `Clicked → ${data.page?.url} (surface=${data.surface}, dir=${data.page?.dir}, newErrors=${errs.length})`,
            );
            setExitCode(report(data));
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
        setExitCode(report(data));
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
        setExitCode(report(data));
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
            setExitCode(report(data));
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
        setExitCode(report(data));
    });

    addLocatorOptions(
        program
            .command("upload <file>")
            .description("Click a file-chooser trigger and upload a local file"),
    ).action(async (file: string, opts: LocatorOpts) => {
        const absFile = resolve(file);
        if (!existsSync(absFile)) {
            out(`FAIL: File not found: ${absFile}`);
            setExitCode(1);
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
        setExitCode(report(data));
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
        setExitCode(report(data));
    });

    program
        .command("reload")
        .description("Reload current page and wait for UI settle")
        .action(async () => {
            const data = await call("/reload", {});
            out(
                `Reloaded → ${data.page?.url} (dir=${data.page?.dir}, newErrors=${(data.newIssues as RuntimeIssue[]).length})`,
            );
            setExitCode(report(data));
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
            setExitCode(report(data));
        });

    program
        .command("state")
        .description("Inspect URL, surface, badge, IndexedDB counts, chrome.storage & errors")
        .option("--json", "Emit JSON state", false)
        .action(async (opts: { json: boolean }) => {
            const data = await call("/state", {});
            if (opts.json) {
                out(JSON.stringify(data, null, 2));
                const errs = (data.issues as RuntimeIssue[]) ?? [];
                setExitCode(errs.length > 0 || data.page?.hasErrorBoundary ? 1 : 0);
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
            setExitCode(errs.length > 0 || data.page?.hasErrorBoundary ? 1 : 0);
        });

    addLocatorOptions(
        program
            .command("screenshot [path]")
            .description(
                "Capture 2x PNG screenshot of viewport, --full-page, or matched element/frame (default: .verify-evidence/<timestamp>.png)",
            )
            .option(
                "--full-page",
                "Capture the full scrollable page instead of the viewport",
                false,
            ),
    ).action(async (outPath: string | undefined, opts: LocatorOpts & { fullPage: boolean }) => {
        const hasTarget = Boolean(
            opts.selector || opts.role || opts.label || opts.text || opts.frame !== undefined,
        );
        if (opts.fullPage && hasTarget) {
            out(
                "FAIL: Cannot combine --full-page with a locator or --frame target. Use either --full-page or an element/--frame locator.",
            );
            setExitCode(1);
            return;
        }
        const stamp = new Date()
            .toISOString()
            .replaceAll(":", "-")
            .replace(/\.\d+Z$/, "Z");
        const dest = outPath ? resolve(outPath) : join(EVIDENCE_DIR, `${stamp}.png`);
        await call("/screenshot", {
            path: dest,
            fullPage: opts.fullPage,
            ...toLocatorPayload(opts),
        });
        out(`Screenshot → ${relative(ROOT, dest)}`);
        setExitCode(0);
    });
}
