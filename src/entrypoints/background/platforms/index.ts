import type { MediaEstimate } from "@app-types/platforms.types";
import type { ParsedPlatformMedia } from "@lib/platformUrl";
import type { PageHtmlFetcher } from "@lib/utils";

import type { VideoMetadataInput } from "@/db";

import { estimateKick, fetchKickMetadata } from "./kick";
import { estimateTwitch, fetchTwitchMetadata } from "./twitch";
import { estimateYoutube, fetchYoutubeMetadata } from "./youtube";

export { estimateGenericMedia } from "./generic";
export {
    aggregatePlaylistFormats,
    DEFAULT_MAX_PLAYLIST_ITEMS,
    fetchYoutubePlaylistPage,
    type PlaylistPage,
} from "./youtube";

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
