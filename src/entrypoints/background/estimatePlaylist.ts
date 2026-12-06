import type { PlaylistEstimateSnapshot, VodMediaEstimate } from "@app-types/platforms.types";
import type { EstimatePlaylistMessage, YoutubeContinuationRequest } from "@app-types/types";
import {
    type CachedPlaylistManifest,
    getMediaCache,
    getPlaylistManifestCache,
    savePlaylistManifestCache,
} from "@lib/mediaCache";
import {
    getMediaEstimateErrorCode,
    isMediaEstimateErrorCode,
    MediaEstimateError,
    type MediaEstimateErrorCode,
} from "@lib/mediaEstimateError";
import { extractYoutubePlaylistId } from "@lib/platformUrl";
import {
    aggregatePlaylistFormats,
    createLiveYoutubePlaylistSource,
    DEFAULT_MAX_PLAYLIST_ITEMS,
    type YoutubePlaylistSourcePort,
} from "@lib/youtubePlaylist";

import { sendTabMessage } from "@/messaging";

const DEFAULT_CONCURRENCY = 3;

export type PlaylistEstimatorOptions = {
    source?: YoutubePlaylistSourcePort;
    concurrency?: number;
    maxItems?: number;
};

export type PlaylistEstimator = {
    handle(message: EstimatePlaylistMessage, tabId?: number): Promise<PlaylistEstimateSnapshot>;
    dispose(): void;
};

type EstimationState = {
    vodEstimates: Map<string, VodMediaEstimate>;
    failedByVideoId: Map<string, MediaEstimateErrorCode>;
    liveVideoIds: Set<string>;
};

function buildIdleSnapshot(
    playlistId: string,
    manifest?: CachedPlaylistManifest,
): PlaylistEstimateSnapshot {
    return {
        playlistId,
        status: "idle",
        ...(manifest?.title !== undefined && { title: manifest.title }),
        durationSeconds: 0,
        hasAudio: false,
        counts: {
            discovered: manifest?.items.length ?? 0,
            estimated: 0,
            skipped: 0,
            truncated: manifest?.truncated ?? false,
        },
        formats: [],
    };
}

function buildCompleteSnapshot(
    manifest: CachedPlaylistManifest,
    state: EstimationState,
): { snapshot: PlaylistEstimateSnapshot; dominantFailureCode: MediaEstimateErrorCode } {
    const aggregated = aggregatePlaylistFormats(manifest.items, state.vodEstimates);
    let skipped = 0;
    const reasonCounts = new Map<MediaEstimateErrorCode, number>();
    const recordReason = (code: MediaEstimateErrorCode) => {
        skipped++;
        reasonCounts.set(code, (reasonCounts.get(code) ?? 0) + 1);
    };

    for (const item of manifest.items) {
        if (item.isPlayable === false) recordReason("unavailable");
        else if (item.isLive || state.liveVideoIds.has(item.videoId)) {
            recordReason("stream_offline");
        } else {
            const failedCode = state.failedByVideoId.get(item.videoId);
            if (failedCode) recordReason(failedCode);
        }
    }

    let dominantFailureCode: MediaEstimateErrorCode = "no_formats";
    let bestCount = 0;
    for (const [code, count] of reasonCounts) {
        if (count > bestCount) {
            bestCount = count;
            dominantFailureCode = code;
        }
    }

    return {
        dominantFailureCode,
        snapshot: {
            playlistId: manifest.playlistId,
            status: "complete",
            ...(manifest.title !== undefined && { title: manifest.title }),
            durationSeconds: aggregated.durationSeconds,
            hasAudio: aggregated.hasAudio,
            counts: {
                discovered: manifest.items.length,
                estimated: aggregated.estimatedCount,
                skipped,
                truncated: manifest.truncated,
            },
            formats: aggregated.formats,
        },
    };
}

async function fetchYoutubeContinuationViaTab(
    continuation: YoutubeContinuationRequest,
    preferredTabId?: number,
): Promise<unknown> {
    const tabIds: number[] = preferredTabId !== undefined ? [preferredTabId] : [];
    if (typeof chrome !== "undefined" && chrome.tabs?.query) {
        try {
            const tabs = await chrome.tabs.query({
                url: ["*://www.youtube.com/*", "*://youtube.com/*"],
            });
            for (const tab of [...tabs].toSorted((a, b) => Number(b.active) - Number(a.active))) {
                if (tab.id !== undefined && !tabIds.includes(tab.id)) tabIds.push(tab.id);
            }
        } catch {
            // Fall back to preferredTabId only.
        }
    }

    for (const tabId of tabIds) {
        try {
            // eslint-disable-next-line no-await-in-loop -- try candidate YouTube tabs sequentially
            const response = await sendTabMessage("fetchYoutubeContinuation", continuation, {
                tabId,
                frameId: 0,
            });
            if (response.success) return response.data;
            const code = isMediaEstimateErrorCode(response.errorCode)
                ? response.errorCode
                : "network_error";
            throw new MediaEstimateError(code, response.message);
        } catch (err) {
            if (err instanceof MediaEstimateError) throw err;
        }
    }

    return undefined;
}

async function hydrateFromCache(
    manifest: CachedPlaylistManifest,
    state: EstimationState,
): Promise<string[]> {
    const candidateIds: string[] = [];
    const seen = new Set<string>();
    for (const item of manifest.items) {
        if (item.isPlayable === false) continue;
        if (item.isLive) {
            state.liveVideoIds.add(item.videoId);
            continue;
        }
        if (!seen.has(item.videoId)) {
            seen.add(item.videoId);
            candidateIds.push(item.videoId);
        }
    }

    const cachedEntries = await Promise.all(
        candidateIds.map(async (videoId) => ({
            videoId,
            estimate: await getMediaCache("youtube", videoId),
        })),
    );

    const uncachedIds: string[] = [];
    for (const { videoId, estimate } of cachedEntries) {
        if (!estimate) {
            uncachedIds.push(videoId);
        } else if (estimate.contentType === "live") {
            state.liveVideoIds.add(videoId);
        } else if (estimate.formats.length > 0) {
            state.vodEstimates.set(videoId, estimate);
        } else {
            state.failedByVideoId.set(videoId, "no_formats");
        }
    }
    return uncachedIds;
}

export function createPlaylistEstimator(options: PlaylistEstimatorOptions = {}): PlaylistEstimator {
    const source =
        options.source ??
        createLiveYoutubePlaylistSource({
            fetchContinuationJson: fetchYoutubeContinuationViaTab,
        });
    const concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY);
    const maxItems = Math.max(1, options.maxItems ?? DEFAULT_MAX_PLAYLIST_ITEMS);

    const inFlight = new Map<string, Promise<PlaylistEstimateSnapshot>>();
    const activeControllers = new Set<AbortController>();

    const discoverManifest = async (
        playlistId: string,
        html: string | undefined,
        tabId: number | undefined,
        signal: AbortSignal,
    ): Promise<CachedPlaylistManifest> => {
        const cached = await getPlaylistManifestCache(playlistId);
        if (cached) return cached;

        const firstPage = await source.fetchFirstPage(playlistId, { html, signal });
        const items = [...firstPage.items];
        let truncated = items.length > maxItems;
        if (truncated) items.length = maxItems;

        let continuationToken = firstPage.continuationToken;
        const { innertubeKey, clientVersion, visitorData } = firstPage;
        const seenTokens = new Set<string>();
        let paginationFailed = false;

        if (innertubeKey && clientVersion) {
            while (!truncated && continuationToken && !seenTokens.has(continuationToken)) {
                seenTokens.add(continuationToken);
                try {
                    // eslint-disable-next-line no-await-in-loop -- continuation tokens are strictly sequential
                    const nextPage = await source.fetchContinuationPage(
                        { token: continuationToken, innertubeKey, clientVersion, visitorData },
                        { signal, tabId },
                    );
                    if (nextPage.items.length === 0) {
                        continuationToken = nextPage.continuationToken;
                        if (continuationToken && !seenTokens.has(continuationToken)) continue;
                        break;
                    }
                    for (const item of nextPage.items) {
                        if (items.length >= maxItems) {
                            truncated = true;
                            break;
                        }
                        items.push(item);
                    }
                    continuationToken = nextPage.continuationToken;
                } catch (err) {
                    if (signal.aborted) throw err;
                    paginationFailed = true;
                    break;
                }
            }
        }

        if (continuationToken) truncated = true;
        if (items.length === 0) {
            throw new MediaEstimateError("unavailable", "This playlist is empty or unavailable");
        }

        const manifest: CachedPlaylistManifest = {
            playlistId,
            ...(firstPage.title !== undefined && { title: firstPage.title }),
            truncated,
            items,
        };
        if (!paginationFailed) {
            await savePlaylistManifestCache(playlistId, manifest);
        }
        return manifest;
    };

    const runEstimation = async (
        playlistId: string,
        av1Supported: boolean | undefined,
        html: string | undefined,
        tabId: number | undefined,
    ): Promise<PlaylistEstimateSnapshot> => {
        const controller = new AbortController();
        activeControllers.add(controller);

        try {
            const manifest = await discoverManifest(playlistId, html, tabId, controller.signal);
            const state: EstimationState = {
                vodEstimates: new Map(),
                failedByVideoId: new Map(),
                liveVideoIds: new Set(),
            };
            const queue = await hydrateFromCache(manifest, state);
            let rateLimitError: MediaEstimateError | undefined;

            const worker = async () => {
                while (queue.length > 0 && !controller.signal.aborted) {
                    const videoId = queue.shift();
                    if (!videoId) break;

                    try {
                        // eslint-disable-next-line no-await-in-loop -- each worker processes one video at a time
                        const estimate = await source.estimateVideo(videoId, {
                            av1Supported,
                            signal: controller.signal,
                        });
                        if (controller.signal.aborted) return;
                        if (estimate.contentType === "live") {
                            state.liveVideoIds.add(videoId);
                        } else if (estimate.formats.length > 0) {
                            state.vodEstimates.set(videoId, estimate);
                        } else {
                            state.failedByVideoId.set(videoId, "no_formats");
                        }
                    } catch (err) {
                        if (controller.signal.aborted) return;
                        const code = getMediaEstimateErrorCode(err);
                        if (code === "rate_limited") {
                            rateLimitError =
                                err instanceof MediaEstimateError
                                    ? err
                                    : new MediaEstimateError("rate_limited", "Rate limited");
                            controller.abort();
                            return;
                        }
                        state.failedByVideoId.set(videoId, code);
                    }
                }
            };

            const workerCount = Math.min(concurrency, queue.length);
            if (workerCount > 0) {
                await Promise.all(Array.from({ length: workerCount }, () => worker()));
            }

            if (rateLimitError) throw rateLimitError;

            const { snapshot, dominantFailureCode } = buildCompleteSnapshot(manifest, state);
            if (snapshot.counts.estimated === 0) {
                throw new MediaEstimateError(
                    dominantFailureCode,
                    "No estimable videos found in this playlist",
                );
            }
            return snapshot;
        } finally {
            activeControllers.delete(controller);
        }
    };

    const handlePeek = async (
        playlistId: string,
        key: string,
    ): Promise<PlaylistEstimateSnapshot> => {
        const running = inFlight.get(key);
        if (running) return running;

        const cachedManifest = await getPlaylistManifestCache(playlistId);
        if (!cachedManifest) return buildIdleSnapshot(playlistId);

        const state: EstimationState = {
            vodEstimates: new Map(),
            failedByVideoId: new Map(),
            liveVideoIds: new Set(),
        };
        const uncachedIds = await hydrateFromCache(cachedManifest, state);
        if (uncachedIds.length > 0 || state.vodEstimates.size === 0) {
            return buildIdleSnapshot(playlistId, cachedManifest);
        }

        return buildCompleteSnapshot(cachedManifest, state).snapshot;
    };

    const handle = async (
        message: EstimatePlaylistMessage,
        tabId?: number,
    ): Promise<PlaylistEstimateSnapshot> => {
        const playlistId = extractYoutubePlaylistId(message.url);
        if (!playlistId) {
            throw new MediaEstimateError("unsupported_url", "Unsupported or non-playlist URL");
        }

        const key = `${playlistId}:${message.av1Supported ? "av1" : "default"}`;
        if (message.intent === "peek") {
            return handlePeek(playlistId, key);
        }

        const existing = inFlight.get(key);
        if (existing) return existing;

        const promise = runEstimation(
            playlistId,
            message.av1Supported,
            message.html,
            tabId,
        ).finally(() => {
            if (inFlight.get(key) === promise) inFlight.delete(key);
        });
        inFlight.set(key, promise);
        return promise;
    };

    const dispose = () => {
        for (const controller of activeControllers) controller.abort();
        activeControllers.clear();
        inFlight.clear();
    };

    return { handle, dispose };
}
