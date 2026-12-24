import { createCustomUrlCheck } from "./checks/customUrl";
import { genericDash } from "./checks/genericDash";
import { genericDirect } from "./checks/genericDirect";
import { genericHls } from "./checks/genericHls";
import { usageWebrtc } from "./checks/usageWebrtc";
import { youtubeHover } from "./checks/youtubeHover";
import { youtubeLive } from "./checks/youtubeLive";
import { youtubePlaylist } from "./checks/youtubePlaylist";
import { youtubeQualityMenu } from "./checks/youtubeQualityMenu";
import { youtubeVod } from "./checks/youtubeVod";
import { runLiveChecks } from "./runner";
import { type LiveCheck, type LiveCheckName, type LiveReport } from "./types";

const LIVE_CHECKS: readonly LiveCheck[] = [
    youtubeVod,
    youtubeLive,
    youtubeQualityMenu,
    youtubePlaylist,
    youtubeHover,
    genericHls,
    genericDash,
    genericDirect,
    usageWebrtc,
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
