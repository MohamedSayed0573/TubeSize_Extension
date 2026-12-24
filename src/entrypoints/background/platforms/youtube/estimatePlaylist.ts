import type { MediaEstimate, PlaylistEstimate, VodMediaEstimate } from "@app-types/platforms.types";
import type { EstimatePlaylistMessage, PlaylistProgress } from "@app-types/types";
import type { MediaEstimateError, MediaEstimateErrorCode } from "@shared/domain/mediaEstimateError";
import type { ParsedYoutubePlaylist } from "@shared/domain/platformUrl";
import {
    type CachedPlaylistManifest,
    getMediaCache,
    getPlaylistManifestCache,
    savePlaylistManifestCache,
} from "@shared/extension/mediaCache";
import { Effect } from "effect";

import { attemptPromise, failWith } from "@/entrypoints/background/media";

import { estimateYoutube } from "./estimate";
import {
    aggregatePlaylistFormats,
    DEFAULT_MAX_PLAYLIST_ITEMS,
    fetchYoutubePlaylistPage,
    type PlaylistPage,
} from "./playlist";

export type YoutubePlaylistEstimateContext = {
    intent?: EstimatePlaylistMessage["intent"];
    av1Supported?: boolean;
    onProgress?: (progress: PlaylistProgress) => void;
};

type State = {
    vods: Map<string, VodMediaEstimate>;
    failed: Map<string, MediaEstimateErrorCode>;
    liveIds: Set<string>;
};

const emptyState = (): State => ({ vods: new Map(), failed: new Map(), liveIds: new Set() });

function recordEstimate(id: string, est: MediaEstimate, s: State) {
    if (est.contentType === "live") s.liveIds.add(id);
    else if (est.formats.length > 0) s.vods.set(id, est);
    else s.failed.set(id, "no_formats");
}

function buildEstimate(manifest: CachedPlaylistManifest, s: State) {
    const agg = aggregatePlaylistFormats(manifest.items, s.vods);
    const counts = new Map<MediaEstimateErrorCode, number>();
    let skipped = 0;
    for (const item of manifest.items) {
        const code =
            item.isPlayable === false
                ? "unavailable"
                : item.isLive || s.liveIds.has(item.videoId)
                  ? "stream_offline"
                  : s.failed.get(item.videoId);
        if (code) {
            skipped++;
            counts.set(code, (counts.get(code) ?? 0) + 1);
        }
    }
    const dominantFailureCode =
        [...counts.entries()].toSorted((a, b) => b[1] - a[1])[0]?.[0] ?? "no_formats";
    const estimate: PlaylistEstimate = {
        playlistId: manifest.playlistId,
        ...(manifest.title !== undefined && { title: manifest.title }),
        durationSeconds: agg.durationSeconds,
        hasAudio: agg.hasAudio,
        counts: {
            discovered: manifest.items.length,
            estimated: agg.estimatedCount,
            skipped,
            truncated: manifest.truncated,
        },
        formats: agg.formats,
    };
    return { dominantFailureCode, estimate };
}

const hydrateFromCache = Effect.fnUntraced(function* (
    manifest: CachedPlaylistManifest,
    s: State,
): Effect.fn.Return<string[], MediaEstimateError> {
    const ids = new Set<string>();
    for (const item of manifest.items) {
        if (item.isPlayable === false) continue;
        if (item.isLive) s.liveIds.add(item.videoId);
        else ids.add(item.videoId);
    }
    const uncached: string[] = [];
    const cached = yield* attemptPromise(() =>
        Promise.all([...ids].map(async (id) => [id, await getMediaCache("youtube", id)] as const)),
    );
    for (const [id, est] of cached) {
        if (!est) uncached.push(id);
        else recordEstimate(id, est, s);
    }
    return uncached;
});

export function createYoutubePlaylistEstimator(deps?: {
    fetchFirstPage?: (playlistId: string) => Effect.Effect<PlaylistPage, MediaEstimateError>;
    estimateVideo?: (
        mediaId: string,
        av1Supported?: boolean,
    ) => Effect.Effect<MediaEstimate, MediaEstimateError>;
    concurrency?: number;
    maxItems?: number;
}): (
    playlist: ParsedYoutubePlaylist,
    context?: YoutubePlaylistEstimateContext,
) => Effect.Effect<PlaylistEstimate | null, MediaEstimateError> {
    const fetchFirstPage = deps?.fetchFirstPage ?? fetchYoutubePlaylistPage;
    const estimateVideo =
        deps?.estimateVideo ??
        ((mediaId: string, av1Supported?: boolean) =>
            estimateYoutube(
                { kind: "media", platform: "youtube", mediaId, isShorts: false },
                { av1Supported },
            ));
    const concurrency = Math.max(1, Math.trunc(deps?.concurrency ?? 3));
    const maxItems = Math.max(1, deps?.maxItems ?? DEFAULT_MAX_PLAYLIST_ITEMS);

    const discoverManifest = Effect.fnUntraced(function* (
        playlistId: string,
    ): Effect.fn.Return<CachedPlaylistManifest, MediaEstimateError> {
        const cached = yield* attemptPromise(() => getPlaylistManifestCache(playlistId));
        if (cached) return cached;
        const page = yield* fetchFirstPage(playlistId);
        const items = page.items.slice(0, maxItems);
        if (items.length === 0) {
            return yield* failWith("unavailable", "Empty playlist");
        }

        const manifest: CachedPlaylistManifest = {
            playlistId,
            ...(page.title !== undefined && { title: page.title }),
            truncated: (page.hasMore ?? false) || page.items.length > maxItems,
            items,
        };
        yield* attemptPromise(() => savePlaylistManifestCache(playlistId, manifest));
        return manifest;
    });

    const runEstimation = Effect.fnUntraced(function* (
        playlistId: string,
        { av1Supported, onProgress }: YoutubePlaylistEstimateContext,
    ): Effect.fn.Return<PlaylistEstimate, MediaEstimateError> {
        const manifest = yield* discoverManifest(playlistId);
        const s = emptyState();
        const uncachedIds = yield* hydrateFromCache(manifest, s);

        const total = manifest.items.length;
        let completed = total - uncachedIds.length;
        onProgress?.({ completed, total });

        yield* Effect.forEach(
            uncachedIds,
            (id) =>
                estimateVideo(id, av1Supported).pipe(
                    Effect.map((est) => recordEstimate(id, est, s)),
                    Effect.catchIf(
                        ({ code }) => code !== "rate_limited",
                        ({ code }) => Effect.sync(() => s.failed.set(id, code)),
                    ),
                    Effect.tap(() =>
                        Effect.sync(() => onProgress?.({ completed: ++completed, total })),
                    ),
                ),
            { concurrency, discard: true },
        );

        const { estimate, dominantFailureCode } = buildEstimate(manifest, s);
        if (estimate.counts.estimated === 0) {
            return yield* failWith(dominantFailureCode, "No estimable videos");
        }
        if (s.liveIds.size > 0 || s.failed.size > 0) {
            const items = manifest.items.map((item) => {
                if (s.liveIds.has(item.videoId)) return { ...item, isLive: true };
                const failed = s.failed.get(item.videoId);
                return failed && failed !== "network_error" ? { ...item, isPlayable: false } : item;
            });
            yield* attemptPromise(() =>
                savePlaylistManifestCache(playlistId, { ...manifest, items }),
            );
        }
        return estimate;
    });

    const peek = Effect.fnUntraced(function* (
        playlistId: string,
    ): Effect.fn.Return<PlaylistEstimate | null, MediaEstimateError> {
        const manifest = yield* attemptPromise(() => getPlaylistManifestCache(playlistId));
        if (!manifest) return null;
        const s = emptyState();
        const uncachedIds = yield* hydrateFromCache(manifest, s);
        return uncachedIds.length === 0 && s.vods.size > 0
            ? buildEstimate(manifest, s).estimate
            : null;
    });

    return ({ playlistId }, context = {}) =>
        context.intent === "peek" ? peek(playlistId) : runEstimation(playlistId, context);
}

export const estimateYoutubePlaylist = createYoutubePlaylistEstimator();
