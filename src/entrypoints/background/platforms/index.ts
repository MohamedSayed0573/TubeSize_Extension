import type { MediaEstimate, PlaylistEstimate } from "@app-types/platforms.types";
import type { EstimatePlaylistMessage } from "@app-types/types";
import { MediaEstimateError } from "@lib/mediaEstimateError";
import { parsePlatformUrl, type ParsedPlatformMedia } from "@lib/platformUrl";
import type { PageHtmlFetcher } from "@lib/utils";

import type { VideoMetadataInput } from "@/db";

import { estimateKick, fetchKickMetadata } from "./kick";
import { estimateTwitch, fetchTwitchMetadata } from "./twitch";
import { estimateYoutube, estimateYoutubePlaylist, fetchYoutubeMetadata } from "./youtube";

export { estimateGenericMedia } from "./generic";

export type PlatformEstimateContext = {
    isFromPopup?: boolean;
    html?: string;
    av1Supported?: boolean;
};

export function estimatePlatformMedia(
    media: ParsedPlatformMedia,
    context: PlatformEstimateContext = {},
): Promise<MediaEstimate> {
    switch (media.platform) {
        case "youtube":
            return estimateYoutube(media, context);
        case "twitch":
            return estimateTwitch(media, context);
        case "kick":
            return estimateKick(media, context);
        default: {
            const exhaustive: never = media;
            return exhaustive;
        }
    }
}

export async function estimatePlatformPlaylist(
    message: EstimatePlaylistMessage,
): Promise<PlaylistEstimate | null> {
    const parsed = parsePlatformUrl(message.url);
    if (parsed?.kind !== "playlist") {
        throw new MediaEstimateError("unsupported_url", "Not a playlist URL");
    }

    switch (parsed.platform) {
        case "youtube":
            return estimateYoutubePlaylist(parsed, {
                intent: message.intent,
                av1Supported: message.av1Supported,
            });
        default: {
            const exhaustive: never = parsed;
            return exhaustive;
        }
    }
}

export function fetchPlatformMetadata(
    media: ParsedPlatformMedia,
    url: string,
    fetchHtml: PageHtmlFetcher,
): Promise<VideoMetadataInput | undefined> {
    switch (media.platform) {
        case "youtube":
            return fetchYoutubeMetadata(media);
        case "twitch":
            return fetchTwitchMetadata(media, url, fetchHtml);
        case "kick":
            return fetchKickMetadata(media, url, fetchHtml);
        default: {
            const exhaustive: never = media;
            return exhaustive;
        }
    }
}
