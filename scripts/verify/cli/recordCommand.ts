import { existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { type Command, Option } from "commander";

import { LangSchema, SeedModeSchema } from "../protocol";
import { recordDemo, type Story } from "../record";
import { findDemoWarnings } from "../recordRender";
import type { SeedMode } from "../seed";
import { ensureVerifyPrereqs } from "./preflight";
import { formatSiBytes, out, parsePositiveIntOption, ROOT, type SetExitCode } from "./shared";

interface RecordCliOptions {
    out?: string;
    project: string;
    seed: SeedMode;
    lang: string;
    build: boolean;
    timeout: number;
}

async function loadStory(path: string): Promise<Story> {
    const mod = (await import(pathToFileURL(path).href)) as { default?: unknown };
    if (typeof mod.default !== "function") {
        throw new Error(
            `${path} must default-export an async ({ page, goto, click, … }) => { … } function.`,
        );
    }
    return mod.default as Story;
}

async function runRecordCommand(script: string, opts: RecordCliOptions): Promise<number> {
    const scriptPath = resolve(script);
    if (!existsSync(scriptPath)) {
        out(`FAIL: No story at ${scriptPath}.`);
        return 1;
    }
    // Playwright's bundled ffmpeg has no H.264 encoder.
    if (!Bun.which("ffmpeg")) {
        out("INCONCLUSIVE: ffmpeg not found on PATH (e.g. sudo apt install ffmpeg).");
        return 2;
    }
    const preflight = ensureVerifyPrereqs({
        browser: "chrome",
        build: opts.build,
        checkStale: true,
        root: resolve(opts.project),
    });
    if (!preflight.ok) return preflight.exitCode;

    const report = await recordDemo(
        {
            story: await loadStory(scriptPath),
            extDir: preflight.extDir,
            outPath: resolve(opts.out ?? join(dirname(scriptPath), "demo.mp4")),
            seed: opts.seed,
            lang: opts.lang,
            timeoutMs: opts.timeout,
        },
        out,
    );

    out(`Saved ${report.outPath} (${report.seconds.toFixed(1)}s, ${formatSiBytes(report.bytes)})`);
    out(`Before/after stills in ${report.stepsDir}:`);
    for (const [i, step] of report.steps.entries()) {
        const at = step.start.toFixed(1).padStart(5);
        out(`  ${String(i + 1).padStart(2, "0")}.png  ${at}s  ${step.label}`);
    }
    for (const warning of findDemoWarnings(report)) out(`  [!] ${warning}`);
    for (const issue of report.issues) {
        out(`  [✗] ${issue.source}/${issue.level}: ${issue.message}`);
    }
    return report.issues.length > 0 ? 1 : 0;
}

export function registerRecordCommand(program: Command, setExitCode: SetExitCode): void {
    program
        .command("record <story>")
        .description("Rehearse a story script you wrote, then record it as a captioned MP4")
        .option("--out <file>", "Output MP4 (default: demo.mp4 beside the story)")
        .option(
            "--project <dir>",
            "Checkout whose build to record, e.g. another worktree",
            relative(process.cwd(), ROOT) || ".",
        )
        .addOption(
            new Option("--seed <mode>", "Seed mode")
                .choices(SeedModeSchema.options)
                .default("full"),
        )
        .addOption(
            new Option("--lang <lang>", "UI language").choices(LangSchema.options).default("en"),
        )
        .option("--build", "Rebuild extension before recording", false)
        .option("--timeout <ms>", "Launch timeout in ms", parsePositiveIntOption, 30_000)
        .action(async (script: string, opts: RecordCliOptions) => {
            setExitCode(await runRecordCommand(script, opts));
        });
}
