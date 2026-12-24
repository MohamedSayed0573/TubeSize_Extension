import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { $ } from "bun";

import { getChangeBase } from "./base";

const EXEMPTION = /^Untestable-fix: \S.*/m;

export function isProvableFix(subject: string, files: readonly string[]): boolean {
    return (
        /^fix(\(.+\))?!?:/.test(subject) &&
        files.some((file) => file.startsWith("src/") && !file.startsWith("src/tests/")) &&
        files.some(isTestFile)
    );
}

function isTestFile(file: string): boolean {
    return /^src\/tests\/.+\.test\.tsx?$/.test(file);
}

async function passesOnCodeBefore(commit: string, testsFrom: string, tests: readonly string[]) {
    const dir = mkdtempSync(join(tmpdir(), "tubesize-fix-tests-"));
    try {
        await $`git archive ${commit}^ | tar -x -C ${dir}`.quiet();
        await $`git archive ${testsFrom} src/tests | tar -x -C ${dir}`.quiet();
        for (const generated of ["node_modules", ".wxt"]) {
            symlinkSync(resolve(generated), join(dir, generated));
        }
        const run = await $`bun test ${tests}`.cwd(dir).nothrow().quiet();
        return run.exitCode === 0;
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

async function getUnprovenFix(commit: string, tip: string): Promise<string | undefined> {
    const message = await $`git log -1 --format=%B ${commit}`.text();
    const subject = message.split("\n", 1)[0]!;
    const changed = await $`git diff --name-only --diff-filter=AM ${commit}^ ${commit}`.text();
    const files = changed.trim().split("\n");
    if (!isProvableFix(subject, files) || EXEMPTION.test(message)) return undefined;

    const tests = files.filter(isTestFile);
    if (!(await passesOnCodeBefore(commit, commit, tests))) return undefined;
    if (!(await passesOnCodeBefore(commit, tip, tests))) return undefined;
    return `  ${commit.slice(0, 8)} ${subject}\n    ${tests.join("\n    ")}`;
}

if (import.meta.main) {
    const [base = await getChangeBase(), tip = "HEAD"] = process.argv.slice(2);
    const range = `${base}..${tip}`;
    const commits = (await $`git rev-list --no-merges --reverse ${range}`.text()).trim();
    const unproven: string[] = [];
    for (const commit of commits.split("\n").filter(Boolean)) {
        // eslint-disable-next-line no-await-in-loop -- one test run at a time keeps small machines usable
        const problem = await getUnprovenFix(commit, tip);
        if (problem) unproven.push(problem);
    }
    if (unproven.length > 0) {
        console.error(
            [
                "These fix commits have tests that also pass without the fix:",
                ...unproven,
                "Change a test so that it fails on the code before the fix, then commit it.",
                'If no automated test can show the bug, ask the user, then add "Untestable-fix: <reason>" to the commit message.',
            ].join("\n"),
        );
        process.exit(1);
    }
}
