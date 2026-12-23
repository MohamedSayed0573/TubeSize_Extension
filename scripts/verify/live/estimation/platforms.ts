import { formatSiBytes } from "../../cli/shared";
import { InconclusiveError, type LiveCheck, type LiveCheckKind } from "../types";
import {
    BLOCK_YOUTUBE_VIDEO_ARGS,
    hasPlayableFormats,
    readYoutubeTruth,
    YOUTUBE_VOD_URL,
} from "../youtubePage";
import { resolveYoutubeChannelLiveUrl, type YoutubePlayerGroundTruth } from "./groundTruth";
import { defineEstimationCheck, type LivePrepareResult } from "./harness";
import {
    assertRateMatchesDuration,
    assertRowsMatchYoutubePlayer,
    extractPopupTitle,
    parsePopupFormatRows,
} from "./popup";

// Ground truth must come from a path the extension does not use, or breakage
// would hide in both.

const YOUTUBE_24_7_LIVE_CHANNELS = [
    "https://www.youtube.com/@LofiGirl/live",
    "https://www.youtube.com/@SkyNews/live",
] as const;

function defineYoutubeCheck(spec: {
    name: string;
    kind: LiveCheckKind;
    url: string | (() => Promise<string>);
    isLive: boolean;
}): LiveCheck {
    let truth: YoutubePlayerGroundTruth | null = null;
    return defineEstimationCheck({
        name: spec.name,
        kind: spec.kind,
        url: spec.url,
        extraArgs: BLOCK_YOUTUBE_VIDEO_ARGS,
        // Reported only after ytInitialPlayerResponse was found and parsed.
        gatedPopupCode: "sign_in_required",
        async prepare(page, timeoutMs): Promise<LivePrepareResult> {
            // A missing player response must not hide a broken popup, so read
            // it best-effort and let the popup assertions run regardless.
            truth = await readYoutubeTruth(page, timeoutMs);
            if (!truth || !hasPlayableFormats(truth)) return {};
            return {
                playableEvidence: `YouTube's own watch page reported playabilityStatus OK with ${truth.videoBytesByHeight.size} video resolutions`,
            };
        },
        async assertPopup({ popupText, mediaCacheKeys }) {
            // First, because a broadcast that just ended leaves no live rows to count.
            if (truth && truth.isLive !== spec.isLive) {
                throw new InconclusiveError(
                    `Expected a ${spec.isLive ? "live" : "VOD"} video, but ${truth.videoId} is ${truth.isLive ? "live" : "VOD"}`,
                );
            }
            const rows = parsePopupFormatRows(popupText).filter(
                (r) => r.resolution > 0 && Boolean(r.isLive) === spec.isLive,
            );
            const minRows = spec.isLive ? 2 : 3;
            if (rows.length < minRows) {
                throw new Error(
                    `Expected >=${minRows} ${spec.isLive ? "live" : "VOD"} YouTube quality tiers, got ${rows.length}. Popup: ${popupText.slice(0, 260)}`,
                );
            }
            if (!truth) {
                throw new InconclusiveError(
                    `Popup listed ${rows.length} tiers, but YouTube's player response could not be read from the page for ground truth`,
                );
            }
            const videoId = truth.videoId;
            if (
                !mediaCacheKeys.some((key) => key.startsWith("youtube:") && key.includes(videoId))
            ) {
                throw new Error(
                    `YouTube estimate for ${videoId} was not cached: ${JSON.stringify(mediaCacheKeys)}`,
                );
            }

            const { verifiedCount, maxErrPct } = assertRowsMatchYoutubePlayer(rows, truth);
            if (truth.durationSeconds) assertRateMatchesDuration(rows, truth.durationSeconds);

            const top = rows[0]!;
            const topSize = spec.isLive
                ? `${formatSiBytes((top.rateBytesPerMin ?? 0) * 60)}/hour`
                : formatSiBytes(top.sizeBytes);
            return {
                detail: `"${extractPopupTitle(popupText)}" · ${top.label} ${topSize} (${verifiedCount} tiers matched YouTube's player response, max ${maxErrPct.toFixed(2)}% diff)`,
            };
        },
    });
}

export const PLATFORM_CHECKS: readonly LiveCheck[] = [
    defineYoutubeCheck({
        name: "youtube-vod",
        kind: "platform-vod",
        url: YOUTUBE_VOD_URL,
        isLive: false,
    }),
    defineYoutubeCheck({
        name: "youtube-live",
        kind: "platform-live",
        isLive: true,
        async url() {
            for (const channelLiveUrl of YOUTUBE_24_7_LIVE_CHANNELS) {
                const watchUrl = await resolveYoutubeChannelLiveUrl(channelLiveUrl).catch(
                    () => null,
                );
                if (watchUrl) return watchUrl;
            }
            throw new InconclusiveError(
                `Could not resolve a current broadcast (channels offline, or YouTube blocked this IP): ${YOUTUBE_24_7_LIVE_CHANNELS.join(", ")}`,
            );
        },
    }),
];
