import type { Command } from "commander";

export const VERIFY_HELP_GROUPS = {
    "Suites:": ["doctor", "smoke", "live", "perf", "record"],
    "Session:": ["start", "stop", "status"],
    "Navigate:": ["goto", "popup", "reload"],
    "Inspect:": ["snapshot", "screenshot", "state", "frames", "network"],
    "Interact:": ["click", "hover", "fill", "press", "wait", "upload", "download", "media"],
    "Data:": ["seed"],
} as const satisfies Record<string, readonly string[]>;

export function applyVerifyHelpGroups(program: Command): void {
    const groupOf = new Map<string, string>();
    for (const [heading, names] of Object.entries(VERIFY_HELP_GROUPS)) {
        for (const name of names) groupOf.set(name, heading);
    }
    for (const cmd of program.commands) {
        const heading = groupOf.get(cmd.name());
        if (!heading) throw new Error(`verify command "${cmd.name()}" has no help group`);
        cmd.helpGroup(heading);
    }
    // Commander's implicit `help` command otherwise lands under a stray "Commands:" heading.
    program.commandsGroup("Help:").helpCommand(true);
}
