import { Command } from "commander";

import { applyVerifyHelpGroups } from "./cli/helpGroups";
import { registerInspectCommands } from "./cli/inspectCommand";
import { registerPerfCommand } from "./cli/perfCommand";
import { registerRecordCommand } from "./cli/recordCommand";
import { registerSessionCommands } from "./cli/sessionCommand";
import { registerSuitesCommands } from "./cli/suitesCommand";

async function main(): Promise<number> {
    let exitCode = 0;
    const setExitCode = (code: number) => {
        exitCode = code;
    };

    const program = new Command();
    program
        .name("bun run verify")
        .description("TubeSize Verification CLI (Playwright)")
        .showHelpAfterError()
        .addHelpText(
            "after",
            "\nExit codes: 0 verified | 1 failed | 2 inconclusive (missing Chromium, build, or active session)",
        );

    registerSuitesCommands(program, setExitCode);
    registerSessionCommands(program, setExitCode);
    registerInspectCommands(program, setExitCode);
    registerPerfCommand(program, setExitCode);
    registerRecordCommand(program, setExitCode);
    applyVerifyHelpGroups(program);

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
