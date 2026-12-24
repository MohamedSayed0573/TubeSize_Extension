import { createCustomUrlCheck, ESTIMATION_CHECKS } from "./estimation/checks";
import { PLATFORM_CHECKS } from "./estimation/platforms";
import { runLiveChecks } from "./runner";
import { type LiveCheck, type LiveCheckName, type LiveReport } from "./types";
import { USAGE_CHECKS } from "./usage/checks";

const LIVE_CHECKS: readonly LiveCheck[] = [
    ...PLATFORM_CHECKS,
    ...ESTIMATION_CHECKS,
    ...USAGE_CHECKS,
];

export const LIVE_CHECK_NAMES: readonly LiveCheckName[] = LIVE_CHECKS.map(
    (c) => c.name as LiveCheckName,
);

export function isLiveCheckName(raw: string): raw is LiveCheckName {
    return (LIVE_CHECK_NAMES as readonly string[]).includes(raw);
}

export async function runLiveValidation(opts: {
    extDir: string;
    timeoutMs: number;
    checkNames?: readonly LiveCheckName[];
    customUrl?: string;
}): Promise<LiveReport> {
    const checks = opts.customUrl
        ? [createCustomUrlCheck(opts.customUrl)]
        : LIVE_CHECKS.filter(
              (c) => !opts.checkNames || opts.checkNames.includes(c.name as LiveCheckName),
          );

    return await runLiveChecks({
        extDir: opts.extDir,
        timeoutMs: opts.timeoutMs,
        checks,
    });
}

export { formatLiveReportMarkdown } from "./report";
export type { LiveCheckName, LiveCheckResult, LiveReport } from "./types";
