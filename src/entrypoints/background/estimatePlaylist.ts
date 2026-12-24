import type { PlaylistEstimate } from "@app-types/platforms.types";
import type { EstimatePlaylistMessage } from "@app-types/types";
import { MediaEstimateError } from "@shared/domain/mediaEstimateError";
import { parsePlatformUrl, type ParsedPlatformPlaylist } from "@shared/domain/platformUrl";
import { Effect } from "effect";

import { estimatePlatformPlaylist, type PlatformPlaylistContext } from "./platforms";

type PlatformPlaylistEstimator = (
    playlist: ParsedPlatformPlaylist,
    context: PlatformPlaylistContext,
) => Effect.Effect<PlaylistEstimate | null, MediaEstimateError>;

export function createEstimatePlaylist(
    estimatePlatform: PlatformPlaylistEstimator = estimatePlatformPlaylist,
): (message: EstimatePlaylistMessage) => Promise<PlaylistEstimate | null> {
    const inFlight = new Map<string, Promise<PlaylistEstimate | null>>();

    return async (message) => {
        const parsed = parsePlatformUrl(message.url);
        if (parsed?.kind !== "playlist") {
            throw new MediaEstimateError("unsupported_url", "Not a playlist URL");
        }

        const key = `${parsed.platform}:${parsed.playlistId}:${message.av1Supported ? "av1" : "default"}`;
        const existing = inFlight.get(key);
        if (existing) return existing;

        const context: PlatformPlaylistContext = {
            intent: message.intent,
            av1Supported: message.av1Supported,
        };
        if (message.intent === "peek") {
            return Effect.runPromise(estimatePlatform(parsed, context));
        }

        const pending = Effect.runPromise(estimatePlatform(parsed, context)).finally(() => {
            if (inFlight.get(key) === pending) inFlight.delete(key);
        });
        inFlight.set(key, pending);
        return pending;
    };
}

export const estimatePlaylist = createEstimatePlaylist();
