import { $ } from "bun";

export async function getChangeBase(): Promise<string> {
    const base = await $`git merge-base origin/main HEAD`.nothrow().quiet();
    if (base.exitCode !== 0) {
        console.error("Cannot find where this branch left origin/main. Run: git fetch origin main");
        process.exit(1);
    }
    return base.stdout.toString().trim();
}
