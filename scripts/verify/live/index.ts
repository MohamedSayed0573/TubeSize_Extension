import { createCustomUrlCheck, ESTIMATION_CHECKS } from "./estimation/checks";
import { PLATFORM_CHECKS } from "./estimation/platforms";
import { runLiveChecks } from "./runner";
import { type LiveCheck, type LiveCheckName, type LiveReport } from "./types";
import { USAGE_CHECKS } from "./usage/checks";
import { YOUTUBE_PAGE_CHECKS } from "./youtubeUi/checks";

const LIVE_CHECKS: readonly LiveCheck[] = [
    ...PLATFORM_CHECKS,
    ...YOUTUBE_PAGE_CHECKS,
    ...ESTIMATION_CHECKS,
    ...USAGE_CHECKS,
];

export const LIVE_CHECK_NAMES: readonly LiveCheckName[] = LIVE_CHECKS.map(
    (c) => c.name as LiveCheckName,
);

function isLiveCheckName(raw: string): raw is LiveCheckName {
    return (LIVE_CHECK_NAMES as readonly string[]).includes(raw);
}

const YOUTUBE_GROUP = "youtube";
const YOUTUBE_CHECK_NAMES = LIVE_CHECK_NAMES.filter((name) => name.startsWith("youtube-"));
const YOUTUBE_MAX_DATA_MB = 60;

/** Expands the `youtube` shortcut and separates names no check has. */
export function resolveLiveCheckNames(args: readonly string[]): {
    names: LiveCheckName[];
    unknown: string[];
} {
    const expanded = args.flatMap((arg) => (arg === YOUTUBE_GROUP ? YOUTUBE_CHECK_NAMES : [arg]));
    return {
        names: [...new Set(expanded.filter(isLiveCheckName))],
        unknown: expanded.filter((name) => !isLiveCheckName(name)),
    };
}

/** YouTube checks load no video, so passing this means something went wrong. */
export function defaultMaxDataMb(names: readonly LiveCheckName[] | undefined): number | undefined {
    return names?.every((name) => YOUTUBE_CHECK_NAMES.includes(name))
        ? YOUTUBE_MAX_DATA_MB
        : undefined;
}

export async function runLiveValidation(opts: {
    extDir: string;
    timeoutMs: number;
    checkNames?: readonly LiveCheckName[];
    customUrl?: string;
    maxDataMb?: number;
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
        ...(opts.maxDataMb !== undefined && { maxDataBytes: opts.maxDataMb * 1_000_000 }),
    });
}

export type { LiveCheckName, LiveCheckResult, LiveReport } from "./types";
