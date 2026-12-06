import type { MediaEstimate, PlaylistEstimate, VodMediaEstimate } from "@app-types/platforms.types";
import type { EstimatePlaylistMessage } from "@app-types/types";
import {
    type CachedPlaylistManifest,
    getMediaCache,
    getPlaylistManifestCache,
    savePlaylistManifestCache,
} from "@lib/mediaCache";
import {
    getMediaEstimateErrorCode,
    MediaEstimateError,
    type MediaEstimateErrorCode,
} from "@lib/mediaEstimateError";
import { extractYoutubePlaylistId } from "@lib/platformUrl";
import { estimateYoutube } from "@lib/youtube";
import {
    aggregatePlaylistFormats,
    DEFAULT_MAX_PLAYLIST_ITEMS,
    fetchYoutubePlaylistPage,
    type PlaylistPage,
} from "@lib/youtubePlaylist";

export type PlaylistEstimator = {
    handle(message: EstimatePlaylistMessage): Promise<PlaylistEstimate | null>;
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

async function hydrateFromCache(manifest: CachedPlaylistManifest, s: State) {
    const ids = new Set<string>();
    for (const item of manifest.items) {
        if (item.isPlayable === false) continue;
        if (item.isLive) s.liveIds.add(item.videoId);
        else ids.add(item.videoId);
    }
    const uncached: string[] = [];
    const results = await Promise.all(
        [...ids].map(async (id) => [id, await getMediaCache("youtube", id)] as const),
    );
    for (const [id, est] of results) {
        if (!est) uncached.push(id);
        else recordEstimate(id, est, s);
    }
    return uncached;
}

export function createPlaylistEstimator(deps?: {
    fetchFirstPage?: (playlistId: string) => Promise<PlaylistPage>;
    estimateVideo?: (mediaId: string, av1Supported?: boolean) => Promise<MediaEstimate>;
    concurrency?: number;
    maxItems?: number;
}): PlaylistEstimator {
    const fetchFirstPage = deps?.fetchFirstPage ?? fetchYoutubePlaylistPage;
    const estimateVideo =
        deps?.estimateVideo ??
        ((mediaId: string, av1Supported?: boolean) =>
            estimateYoutube(
                { kind: "media", platform: "youtube", mediaId, isShorts: false },
                { av1Supported },
            ));
    const concurrency = Math.max(1, deps?.concurrency ?? 3);
    const maxItems = Math.max(1, deps?.maxItems ?? DEFAULT_MAX_PLAYLIST_ITEMS);
    const inFlight = new Map<string, Promise<PlaylistEstimate>>();

    const discoverManifest = async (playlistId: string) => {
        const cached = await getPlaylistManifestCache(playlistId);
        if (cached) return cached;
        const page = await fetchFirstPage(playlistId);
        const items = page.items.slice(0, maxItems);
        if (items.length === 0) throw new MediaEstimateError("unavailable", "Empty playlist");

        const manifest: CachedPlaylistManifest = {
            playlistId,
            ...(page.title !== undefined && { title: page.title }),
            truncated: (page.hasMore ?? false) || page.items.length > maxItems,
            items,
        };
        await savePlaylistManifestCache(playlistId, manifest);
        return manifest;
    };

    const runEstimation = async (playlistId: string, av1?: boolean) => {
        const manifest = await discoverManifest(playlistId);
        const s = emptyState();
        const queue = await hydrateFromCache(manifest, s);
        let rateLimitErr: MediaEstimateError | undefined;

        const worker = async () => {
            while (queue.length > 0 && !rateLimitErr) {
                const id = queue.shift()!;
                try {
                    // eslint-disable-next-line no-await-in-loop -- one video per worker at a time
                    const est = await estimateVideo(id, av1);
                    if (!rateLimitErr) recordEstimate(id, est, s);
                } catch (err) {
                    if (rateLimitErr) return;
                    const code = getMediaEstimateErrorCode(err);
                    if (code === "rate_limited") {
                        rateLimitErr =
                            err instanceof MediaEstimateError
                                ? err
                                : new MediaEstimateError("rate_limited", "429");
                        return;
                    }
                    s.failed.set(id, code);
                }
            }
        };

        if (queue.length > 0) {
            await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
        }
        if (rateLimitErr) throw rateLimitErr;

        const { estimate, dominantFailureCode } = buildEstimate(manifest, s);
        if (estimate.counts.estimated === 0) {
            throw new MediaEstimateError(dominantFailureCode, "No estimable videos");
        }
        if (s.liveIds.size > 0 || s.failed.size > 0) {
            const items = manifest.items.map((item) => {
                if (s.liveIds.has(item.videoId)) return { ...item, isLive: true };
                const failed = s.failed.get(item.videoId);
                return failed && failed !== "network_error" ? { ...item, isPlayable: false } : item;
            });
            await savePlaylistManifestCache(playlistId, { ...manifest, items });
        }
        return estimate;
    };

    return {
        handle: async (message) => {
            const playlistId = extractYoutubePlaylistId(message.url);
            if (!playlistId) throw new MediaEstimateError("unsupported_url", "Not a playlist URL");
            const key = `${playlistId}:${message.av1Supported ? "av1" : "default"}`;
            const existing = inFlight.get(key);
            if (existing) return existing;
            if (message.intent === "peek") {
                const manifest = await getPlaylistManifestCache(playlistId);
                if (!manifest) return null;
                const s = emptyState();
                return (await hydrateFromCache(manifest, s)).length === 0 && s.vods.size > 0
                    ? buildEstimate(manifest, s).estimate
                    : null;
            }
            const p = runEstimation(playlistId, message.av1Supported).finally(() => {
                if (inFlight.get(key) === p) inFlight.delete(key);
            });
            inFlight.set(key, p);
            return p;
        },
    };
}
