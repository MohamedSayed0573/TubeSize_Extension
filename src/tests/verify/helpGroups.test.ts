import { describe, expect, test } from "bun:test";

import { Command } from "commander";

import { applyVerifyHelpGroups, VERIFY_HELP_GROUPS } from "../../../scripts/verify/cli/helpGroups";
import { registerInspectCommands } from "../../../scripts/verify/cli/inspectCommand";
import { registerPerfCommand } from "../../../scripts/verify/cli/perfCommand";
import { registerRecordCommand } from "../../../scripts/verify/cli/recordCommand";
import { registerSessionCommands } from "../../../scripts/verify/cli/sessionCommand";
import { registerSuitesCommands } from "../../../scripts/verify/cli/suitesCommand";

const noop = () => {};

function buildProgram(): Command {
    const program = new Command();
    registerSuitesCommands(program, noop);
    registerSessionCommands(program, noop);
    registerInspectCommands(program, noop);
    registerPerfCommand(program, noop);
    registerRecordCommand(program, noop);
    return program;
}

describe("verify help groups", () => {
    test("every registered command maps to exactly one group, and no group lists a missing command", () => {
        const program = buildProgram();
        const registered = program.commands.map((c) => c.name()).toSorted();
        const grouped: string[] = Object.values(VERIFY_HELP_GROUPS).flat().toSorted();
        expect(grouped).toEqual(registered);
    });

    test("help output shows group headings", () => {
        const program = buildProgram();
        applyVerifyHelpGroups(program);
        const help = program.helpInformation();
        for (const heading of Object.keys(VERIFY_HELP_GROUPS)) expect(help).toContain(heading);
        expect(help).toContain("Help:");
        expect(help).not.toContain("Commands:");
    });

    test("throws for an unmapped command", () => {
        const program = buildProgram();
        program.command("mystery");
        expect(() => applyVerifyHelpGroups(program)).toThrow('"mystery"');
    });
});
