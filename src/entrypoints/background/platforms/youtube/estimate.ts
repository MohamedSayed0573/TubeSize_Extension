import type { MediaEstimate } from "@app-types/platforms.types";
import { MediaEstimateError } from "@shared/domain/mediaEstimateError";
import { getPlatformDisplayName, type ParsedYoutubeMedia } from "@shared/domain/platformUrl";
import { getCachedAv1Support } from "@shared/extension/codecSupport";
import { getMediaCache, saveMediaCache } from "@shared/extension/mediaCache";
import CONFIG from "@shared/utils/constants";

import type { VideoMetadataInput } from "@/db";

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

export async function estimateYoutube(
    media: ParsedYoutubeMedia,
    context: { html?: string; av1Supported?: boolean } = {},
): Promise<MediaEstimate> {
    const { mediaId } = media;
    if (!mediaId) {
        throw new MediaEstimateError("unsupported_url", "No media ID provided");
    }

    const cached = await getMediaCache("youtube", mediaId);
    if (cached) {
        return applyYoutubeShortsFlag(cached, media.isShorts);
    }

    const ytInitialPlayerResponse = await extractYtInitialResponse(mediaId, context.html);
    const { videoDetails, microformat } = ytInitialPlayerResponse;
    const { author: channelName, title, isLive } = videoDetails;
    const channelUrl = microformat?.playerMicroformatRenderer.ownerProfileUrl;

    const baseEstimate = {
        platform: "youtube" as const,
        title,
        channelName,
        thumbnailUrl: getThumbnailUrl(ytInitialPlayerResponse),
        channelUrl,
    };

    let estimate: MediaEstimate;
    if (isLive) {
        const { formats, audio } = parseLiveFormats(ytInitialPlayerResponse, context.av1Supported);
        estimate = { ...baseEstimate, contentType: "live", formats, audio };
    } else {
        const { formats, audio } = parseVideoFormats(ytInitialPlayerResponse, context.av1Supported);
        estimate = {
            ...baseEstimate,
            contentType: "vod",
            durationSeconds: Number(videoDetails.lengthSeconds),
            formats,
            audio,
        };
    }

    // Format picks above 1080p depend on AV1 support, so don't cache picks made
    // before detection ran (e.g. metadata fetched right after install).
    if (context.av1Supported !== undefined) {
        await saveMediaCache(
            "youtube",
            mediaId,
            estimate,
            isLive ? CONFIG.LIVE_CACHE_TTL : undefined,
        );
    }
    return applyYoutubeShortsFlag(estimate, media.isShorts);
}

export async function fetchYoutubeMetadata(media: ParsedYoutubeMedia): Promise<VideoMetadataInput> {
    const data = await estimateYoutube(media, {
        av1Supported: await getCachedAv1Support(),
    });

    return {
        type: "youtube",
        mediaId: media.mediaId,
        title: data.title || data.channelName || getPlatformDisplayName("youtube"),
        channelName: data.channelName ?? "",
        thumbnailUrl: data.thumbnailUrl ?? DEFAULT_YOUTUBE_THUMBNAIL,
        channelUrl: data.channelUrl ?? "",
    };
}
