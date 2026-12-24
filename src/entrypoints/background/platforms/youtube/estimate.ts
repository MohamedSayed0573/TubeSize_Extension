import type { MediaEstimate } from "@app-types/platforms.types";
import type { MediaEstimateError } from "@shared/domain/mediaEstimateError";
import { getPlatformDisplayName, type ParsedYoutubeMedia } from "@shared/domain/platformUrl";
import { getCachedAv1Support } from "@shared/extension/codecSupport";
import { getMediaCache, saveMediaCache } from "@shared/extension/mediaCache";
import CONFIG from "@shared/utils/constants";
import { Effect } from "effect";

import type { VideoMetadataInput } from "@/db";
import { attempt, attemptPromise } from "@/entrypoints/background/media";

import { parseLiveFormats, parseVideoFormats } from "./formats";
import { extractYtInitialResponse, type ytInitialPlayerResponse } from "./innertube";

const DEFAULT_YOUTUBE_THUMBNAIL = "https://www.youtube.com/img/desktop/yt_1200.png";

function getThumbnailUrl(data: ytInitialPlayerResponse): string | undefined {
    return data.videoDetails.thumbnail.thumbnails.toSorted((a, b) => b.width - a.width)[0]?.url;
}

function applyYoutubeShortsFlag(estimate: MediaEstimate, isShorts: boolean): MediaEstimate {
    if (estimate.contentType === "vod" && isShorts) {
        return { ...estimate, isShorts: true };
    }
    return estimate;
}

function toMediaEstimate(
    response: ytInitialPlayerResponse,
    av1Supported: boolean | undefined,
): MediaEstimate {
    const { videoDetails, microformat } = response;
    const baseEstimate = {
        platform: "youtube" as const,
        title: videoDetails.title,
        channelName: videoDetails.author,
        thumbnailUrl: getThumbnailUrl(response),
        channelUrl: microformat?.playerMicroformatRenderer.ownerProfileUrl,
    };

    if (videoDetails.isLive) {
        return {
            ...baseEstimate,
            contentType: "live",
            ...parseLiveFormats(response, av1Supported),
        };
    }
    return {
        ...baseEstimate,
        contentType: "vod",
        durationSeconds: Number(videoDetails.lengthSeconds),
        ...parseVideoFormats(response, av1Supported),
    };
}

export const estimateYoutube = Effect.fnUntraced(function* (
    media: ParsedYoutubeMedia,
    context: { html?: string; av1Supported?: boolean } = {},
): Effect.fn.Return<MediaEstimate, MediaEstimateError> {
    const { mediaId, isShorts } = media;
    const cached = yield* attemptPromise(() => getMediaCache("youtube", mediaId));
    if (cached) return applyYoutubeShortsFlag(cached, isShorts);

    const response = yield* extractYtInitialResponse(mediaId, context.html);
    const estimate = yield* attempt(() => toMediaEstimate(response, context.av1Supported));

    if (context.av1Supported !== undefined) {
        const ttlSeconds = estimate.contentType === "live" ? CONFIG.LIVE_CACHE_TTL : undefined;
        yield* attemptPromise(() => saveMediaCache("youtube", mediaId, estimate, ttlSeconds));
    }
    return applyYoutubeShortsFlag(estimate, isShorts);
});

export async function fetchYoutubeMetadata(media: ParsedYoutubeMedia): Promise<VideoMetadataInput> {
    const av1Supported = await getCachedAv1Support();
    const data = await Effect.runPromise(estimateYoutube(media, { av1Supported }));

    return {
        type: "youtube",
        mediaId: media.mediaId,
        title: data.title || data.channelName || getPlatformDisplayName("youtube"),
        channelName: data.channelName ?? "",
        thumbnailUrl: data.thumbnailUrl ?? DEFAULT_YOUTUBE_THUMBNAIL,
        channelUrl: data.channelUrl ?? "",
    };
}
