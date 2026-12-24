import type { MediaEstimate, PlaylistEstimate } from "@app-types/platforms.types";
import type { EstimatePlaylistMessage, PlaylistProgress } from "@app-types/types";
import type { MediaEstimateError } from "@shared/domain/mediaEstimateError";
import type { ParsedPlatformMedia, ParsedPlatformPlaylist } from "@shared/domain/platformUrl";
import type { PageHtmlFetcher } from "@shared/utils/utils";
import type { Effect } from "effect";

import type { VideoMetadataInput } from "@/db";

import { estimateKick, fetchKickMetadata } from "./kick";
import { estimateTwitch, fetchTwitchMetadata } from "./twitch";
import { estimateYoutube, estimateYoutubePlaylist, fetchYoutubeMetadata } from "./youtube";

export { estimateGenericMedia } from "./generic";

export type PlatformEstimateContext = {
    isFromPopup: boolean;
    html?: string;
    av1Supported?: boolean;
};

export type PlatformPlaylistContext = {
    intent?: EstimatePlaylistMessage["intent"];
    av1Supported?: boolean;
    onProgress?: (progress: PlaylistProgress) => void;
};

export function estimatePlatformMedia(
    media: ParsedPlatformMedia,
    context: PlatformEstimateContext,
): Effect.Effect<MediaEstimate, MediaEstimateError> {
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

export function estimatePlatformPlaylist(
    playlist: ParsedPlatformPlaylist,
    context: PlatformPlaylistContext = {},
): Effect.Effect<PlaylistEstimate | null, MediaEstimateError> {
    switch (playlist.platform) {
        case "youtube":
            return estimateYoutubePlaylist(playlist, context);
        default: {
            const exhaustive: never = playlist.platform;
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
