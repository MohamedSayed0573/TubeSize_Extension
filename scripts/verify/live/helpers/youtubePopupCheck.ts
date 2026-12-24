import { formatSiBytes } from "../../cli/shared";
import { InconclusiveError, type LiveCheck, type LiveCheckKind } from "../types";
import {
    assertRateMatchesDuration,
    assertRowsMatchYoutubePlayer,
    extractPopupTitle,
    parsePopupFormatRows,
} from "./popup";
import { definePopupCheck, type LivePrepareResult } from "./popupCheck";
import {
    BLOCK_YOUTUBE_VIDEO_ARGS,
    hasPlayableFormats,
    readYoutubeTruth,
    type YoutubePlayerGroundTruth,
} from "./youtube";

// Ground truth must come from a path the extension does not use, or breakage
// would hide in both.

/** The popup check that `youtube-vod` and `youtube-live` share. */
export function defineYoutubePopupCheck(spec: {
    name: string;
    kind: LiveCheckKind;
    url: string | (() => Promise<string>);
    isLive: boolean;
}): LiveCheck {
    let truth: YoutubePlayerGroundTruth | null = null;
    return definePopupCheck({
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
            if (!truth || truth.videoBytesByHeight.size === 0) {
                throw new InconclusiveError(
                    `Popup listed ${rows.length} tiers, but YouTube's page gave no formats to compare them with (${truth?.playabilityStatus ?? "no player response"})`,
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
