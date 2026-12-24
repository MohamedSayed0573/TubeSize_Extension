import type { PlaylistEstimate } from "@app-types/platforms.types";
import type { EstimatePlaylistMessage, PlaylistProgress } from "@app-types/types";
import { MediaEstimateError } from "@shared/domain/mediaEstimateError";
import { parsePlatformUrl, type ParsedPlatformPlaylist } from "@shared/domain/platformUrl";
import { Effect } from "effect";

import { estimatePlatformPlaylist, type PlatformPlaylistContext } from "./platforms";

type PlatformPlaylistEstimator = (
    playlist: ParsedPlatformPlaylist,
    context: PlatformPlaylistContext,
) => Effect.Effect<PlaylistEstimate | null, MediaEstimateError>;

type InFlightRun = {
    playlistId: string;
    result: Promise<PlaylistEstimate | null>;
    progress: PlaylistProgress | null;
};

export function createEstimatePlaylist(
    estimatePlatform: PlatformPlaylistEstimator = estimatePlatformPlaylist,
): {
    estimatePlaylist: (message: EstimatePlaylistMessage) => Promise<PlaylistEstimate | null>;
    getPlaylistProgress: (url: string) => PlaylistProgress | null;
} {
    const inFlight = new Map<string, InFlightRun>();

    const estimatePlaylist = async (message: EstimatePlaylistMessage) => {
        const parsed = parsePlatformUrl(message.url);
        if (parsed?.kind !== "playlist") {
            throw new MediaEstimateError("unsupported_url", "Not a playlist URL");
        }

        const key = `${parsed.platform}:${parsed.playlistId}:${message.av1Supported ? "av1" : "default"}`;
        const existing = inFlight.get(key);
        if (existing) return existing.result;

        const context: PlatformPlaylistContext = {
            intent: message.intent,
            av1Supported: message.av1Supported,
        };
        if (message.intent === "peek") {
            return Effect.runPromise(estimatePlatform(parsed, context));
        }

        const result = Effect.runPromise(
            estimatePlatform(parsed, {
                ...context,
                onProgress: (progress) => {
                    const run = inFlight.get(key);
                    if (run) run.progress = progress;
                },
            }),
        ).finally(() => inFlight.delete(key));
        inFlight.set(key, { playlistId: parsed.playlistId, result, progress: null });
        return result;
    };

    const getPlaylistProgress = (url: string) => {
        const parsed = parsePlatformUrl(url);
        if (parsed?.kind !== "playlist") return null;
        const run = [...inFlight.values()].find((r) => r.playlistId === parsed.playlistId);
        return run?.progress ?? null;
    };

    return { estimatePlaylist, getPlaylistProgress };
}

export const { estimatePlaylist, getPlaylistProgress } = createEstimatePlaylist();
