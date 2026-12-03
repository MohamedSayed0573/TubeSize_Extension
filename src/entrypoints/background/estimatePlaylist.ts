import type {
    PlaylistEstimateSnapshot,
    PlaylistEstimateStatus,
    VodMediaEstimate,
} from "@app-types/platforms.types";
import type { EstimatePlaylistMessage, VideoKey } from "@app-types/types";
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
import { extractYoutubePlaylistTarget, type YoutubePlaylistTarget } from "@lib/platformUrl";
import { typedEntries } from "@lib/utils";
import {
    aggregatePlaylistBucket,
    createLiveYoutubePlaylistSource,
    DEFAULT_MAX_PLAYLIST_ITEMS,
    partitionRemainingItems,
    type YoutubePlaylistSourcePort,
} from "@lib/youtubePlaylist";

import { getAllWatchHistory } from "@/db";

const DEFAULT_CONCURRENCY = 3;
const DEFAULT_POLL_INTERVAL_MS = 600;
const DEFAULT_IDLE_LEASE_MS = 10_000;
const DEFAULT_COMPLETED_TTL_MS = 5 * 60_000;

export type PlaylistEstimatorOptions = {
    source?: YoutubePlaylistSourcePort;
    concurrency?: number;
    maxItems?: number;
    pollIntervalMs?: number;
    idleLeaseMs?: number;
    completedTtlMs?: number;
};

export type PlaylistEstimator = {
    handle(message: EstimatePlaylistMessage): Promise<PlaylistEstimateSnapshot>;
    dispose(): void;
};

type ActivePlaylistJob = {
    key: string;
    playlistId: string;
    av1Supported?: boolean;
    status: PlaylistEstimateStatus;
    manifest?: CachedPlaylistManifest;
    discoveryPromise?: Promise<CachedPlaylistManifest>;
    vodEstimates: Map<string, VodMediaEstimate>;
    failedByVideoId: Map<string, MediaEstimateErrorCode>;
    liveVideoIds: Set<string>;
    pendingIds: string[];
    inFlight: boolean;
    abortController?: AbortController;
    leaseTimer?: ReturnType<typeof setTimeout>;
    completedAt?: number;
};

async function readWatchedYoutubeVideoKeys(): Promise<Set<VideoKey>> {
    const history = await getAllWatchHistory();
    const watched = new Set<VideoKey>();
    for (const day of history) {
        for (const [videoKey, bytes] of typedEntries(day.videos)) {
            if (bytes > 0 && videoKey.startsWith("youtube:")) {
                watched.add(videoKey);
            }
        }
    }
    return watched;
}

function pickDominantFailureCode(
    skipReasons: Partial<Record<MediaEstimateErrorCode, number>>,
): MediaEstimateErrorCode {
    let bestCode: MediaEstimateErrorCode = "no_formats";
    let bestCount = 0;

    for (const [code, count] of Object.entries(skipReasons)) {
        if (isMediaEstimateErrorCode(code) && count !== undefined && count > bestCount) {
            bestCount = count;
            bestCode = code;
        }
    }

    return bestCode;
}

function recordSkipReason(
    reasons: Partial<Record<MediaEstimateErrorCode, number>>,
    code: MediaEstimateErrorCode,
): void {
    reasons[code] = (reasons[code] ?? 0) + 1;
}

export function createPlaylistEstimator(options: PlaylistEstimatorOptions = {}): PlaylistEstimator {
    const source = options.source ?? createLiveYoutubePlaylistSource();
    const concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY);
    const maxItems = Math.max(1, options.maxItems ?? DEFAULT_MAX_PLAYLIST_ITEMS);
    const pollIntervalMs = Math.max(50, options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
    const idleLeaseMs = Math.max(250, options.idleLeaseMs ?? DEFAULT_IDLE_LEASE_MS);
    const completedTtlMs = Math.max(1_000, options.completedTtlMs ?? DEFAULT_COMPLETED_TTL_MS);

    const jobs = new Map<string, ActivePlaylistJob>();

    const clearLease = (job: ActivePlaylistJob) => {
        if (job.leaseTimer !== undefined) {
            clearTimeout(job.leaseTimer);
            job.leaseTimer = undefined;
        }
    };

    const stopWorkers = (job: ActivePlaylistJob) => {
        clearLease(job);
        job.abortController?.abort();
        job.abortController = undefined;
        job.inFlight = false;
    };

    const renewLease = (job: ActivePlaylistJob) => {
        clearLease(job);
        if (job.status !== "running") return;
        job.leaseTimer = setTimeout(() => {
            job.leaseTimer = undefined;
            if (job.status === "running") {
                stopWorkers(job);
            }
        }, idleLeaseMs);
    };

    const discoverManifest = async (
        job: ActivePlaylistJob,
        html: string | undefined,
    ): Promise<CachedPlaylistManifest> => {
        const cached = await getPlaylistManifestCache(job.playlistId);
        if (cached) {
            return cached;
        }

        const controller = new AbortController();
        const firstPage = await source.fetchFirstPage(job.playlistId, {
            html,
            signal: controller.signal,
        });

        const items = [...firstPage.items];
        let truncated = items.length > maxItems;
        if (truncated) {
            items.length = maxItems;
        }

        let continuationToken = firstPage.continuationToken;
        const { innertubeKey, clientVersion, visitorData } = firstPage;
        const seenTokens = new Set<string>();

        if (innertubeKey && clientVersion) {
            while (!truncated && continuationToken && !seenTokens.has(continuationToken)) {
                seenTokens.add(continuationToken);
                // eslint-disable-next-line no-await-in-loop -- YouTube playlist continuations are strictly sequential cursor tokens
                const nextPage = await source.fetchContinuationPage(
                    { token: continuationToken, innertubeKey, clientVersion, visitorData },
                    controller.signal,
                );

                if (nextPage.items.length === 0) break;
                for (const item of nextPage.items) {
                    if (items.length >= maxItems) {
                        truncated = true;
                        break;
                    }
                    items.push(item);
                }

                continuationToken = nextPage.continuationToken;
            }
        }

        if (!truncated && continuationToken && items.length >= maxItems) {
            truncated = true;
        }

        if (items.length === 0) {
            throw new MediaEstimateError("no_formats", "Playlist contains no videos");
        }

        const manifest: CachedPlaylistManifest = {
            playlistId: job.playlistId,
            ...(firstPage.title !== undefined && { title: firstPage.title }),
            ...(firstPage.channelName !== undefined && { channelName: firstPage.channelName }),
            ...(firstPage.thumbnailUrl !== undefined && { thumbnailUrl: firstPage.thumbnailUrl }),
            ...(firstPage.declaredTotal !== undefined && {
                declaredTotal: firstPage.declaredTotal,
            }),
            truncated,
            items,
        };

        await savePlaylistManifestCache(job.playlistId, manifest);
        return manifest;
    };

    const startWorkers = (job: ActivePlaylistJob) => {
        if (job.inFlight || job.pendingIds.length === 0) {
            if (job.pendingIds.length === 0 && job.status === "running") {
                job.status = "complete";
                job.completedAt = Date.now();
                clearLease(job);
            }
            return;
        }

        const controller = new AbortController();
        job.abortController = controller;
        job.inFlight = true;
        job.status = "running";
        renewLease(job);

        const queue = [...job.pendingIds];
        let rateLimited = false;

        const worker = async () => {
            while (queue.length > 0 && !controller.signal.aborted && !rateLimited) {
                const videoId = queue.shift();
                if (!videoId) break;

                try {
                    // eslint-disable-next-line no-await-in-loop -- each worker slot processes one video sequentially
                    const estimate = await source.estimateVideo(videoId, {
                        av1Supported: job.av1Supported,
                        signal: controller.signal,
                    });

                    if (controller.signal.aborted) {
                        queue.unshift(videoId);
                        return;
                    }

                    if (estimate.contentType === "live") {
                        job.liveVideoIds.add(videoId);
                    } else if (estimate.formats.length > 0) {
                        job.vodEstimates.set(videoId, estimate);
                    } else {
                        job.failedByVideoId.set(videoId, "no_formats");
                    }
                    job.pendingIds = job.pendingIds.filter((id) => id !== videoId);
                } catch (err) {
                    if (controller.signal.aborted) {
                        queue.unshift(videoId);
                        return;
                    }

                    const code = getMediaEstimateErrorCode(err);
                    if (code === "rate_limited") {
                        rateLimited = true;
                        job.status = "paused_rate_limited";
                        controller.abort();
                        return;
                    }

                    job.failedByVideoId.set(videoId, code);
                    job.pendingIds = job.pendingIds.filter((id) => id !== videoId);
                }
            }
        };

        const workerCount = Math.min(concurrency, queue.length);
        void Promise.all(Array.from({ length: workerCount }, () => worker())).finally(() => {
            if (job.abortController === controller) {
                job.abortController = undefined;
                job.inFlight = false;
            }
            if (rateLimited) {
                clearLease(job);
                return;
            }
            if (job.pendingIds.length === 0 && job.status === "running") {
                job.status = "complete";
                job.completedAt = Date.now();
                clearLease(job);
            }
        });
    };

    const initializeJob = async (
        job: ActivePlaylistJob,
        html: string | undefined,
    ): Promise<CachedPlaylistManifest> => {
        if (job.manifest) return job.manifest;
        if (!job.discoveryPromise) {
            job.discoveryPromise = discoverManifest(job, html).then(
                async (manifest) => {
                    job.manifest = manifest;

                    const uniqueCandidateIds: string[] = [];
                    const seen = new Set<string>();
                    for (const item of manifest.items) {
                        if (item.isPlayable === false) continue;
                        if (item.isLive) {
                            job.liveVideoIds.add(item.videoId);
                            continue;
                        }
                        if (seen.has(item.videoId)) continue;
                        seen.add(item.videoId);
                        uniqueCandidateIds.push(item.videoId);
                    }

                    const cachedEntries = await Promise.all(
                        uniqueCandidateIds.map(async (videoId) => ({
                            videoId,
                            estimate: await getMediaCache("youtube", videoId),
                        })),
                    );

                    const uncachedIds: string[] = [];
                    for (const { videoId, estimate } of cachedEntries) {
                        if (!estimate) {
                            uncachedIds.push(videoId);
                        } else if (estimate.contentType === "live") {
                            job.liveVideoIds.add(videoId);
                        } else if (estimate.formats.length > 0) {
                            job.vodEstimates.set(videoId, estimate);
                        } else {
                            job.failedByVideoId.set(videoId, "no_formats");
                        }
                    }

                    job.pendingIds = uncachedIds;
                    if (uncachedIds.length === 0) {
                        job.status = "complete";
                        job.completedAt = Date.now();
                    } else {
                        startWorkers(job);
                    }

                    return manifest;
                },
                (err) => {
                    jobs.delete(job.key);
                    throw err;
                },
            );
        }

        return job.discoveryPromise;
    };

    const buildSnapshot = (
        job: ActivePlaylistJob,
        manifest: CachedPlaylistManifest,
        watchedKeys: ReadonlySet<VideoKey>,
        target: YoutubePlaylistTarget,
    ): PlaylistEstimateSnapshot => {
        const header = {
            title: manifest.title,
            channelName: manifest.channelName,
            thumbnailUrl: manifest.thumbnailUrl,
        };

        const allBucket = aggregatePlaylistBucket(manifest.items, job.vodEstimates, header);
        const { remainingItems, watchedCount } = partitionRemainingItems(
            manifest.items,
            watchedKeys,
            {
                currentVideoId: target.currentVideoId,
                currentIndex: target.currentIndex,
            },
        );
        const remainingBucket = aggregatePlaylistBucket(remainingItems, job.vodEstimates, header);

        let skipped = 0;
        const skipReasons: Partial<Record<MediaEstimateErrorCode, number>> = {};

        for (const item of manifest.items) {
            if (item.isPlayable === false) {
                skipped++;
                recordSkipReason(skipReasons, "unavailable");
                continue;
            }
            if (item.isLive || job.liveVideoIds.has(item.videoId)) {
                skipped++;
                recordSkipReason(skipReasons, "stream_offline");
                continue;
            }
            const failedCode = job.failedByVideoId.get(item.videoId);
            if (failedCode) {
                skipped++;
                recordSkipReason(skipReasons, failedCode);
            }
        }

        return {
            playlistId: manifest.playlistId,
            status: job.status,
            ...(manifest.title !== undefined && { title: manifest.title }),
            ...(manifest.channelName !== undefined && { channelName: manifest.channelName }),
            ...(manifest.thumbnailUrl !== undefined && { thumbnailUrl: manifest.thumbnailUrl }),
            ...(target.currentVideoId !== undefined && { currentVideoId: target.currentVideoId }),
            ...(target.currentIndex !== undefined && { currentIndex: target.currentIndex }),
            ...(job.status === "running" && job.inFlight && { nextPollMs: pollIntervalMs }),
            counts: {
                discovered: manifest.items.length,
                ...(manifest.declaredTotal !== undefined && {
                    declaredTotal: manifest.declaredTotal,
                }),
                estimated: allBucket.estimatedCount,
                watched: watchedCount,
                skipped,
                skipReasons,
                truncated: manifest.truncated,
            },
            buckets: {
                all: allBucket,
                remaining: remainingBucket,
            },
        };
    };

    const handle = async (message: EstimatePlaylistMessage): Promise<PlaylistEstimateSnapshot> => {
        const target = extractYoutubePlaylistTarget(message.url);
        if (!target) {
            throw new MediaEstimateError("unsupported_url", "Unsupported or non-playlist URL");
        }

        const key = `${target.playlistId}:${message.av1Supported ? "av1" : "default"}`;
        const intent = message.intent ?? "poll";
        let job = jobs.get(key);

        if (
            job &&
            job.status === "complete" &&
            job.completedAt !== undefined &&
            Date.now() - job.completedAt > completedTtlMs
        ) {
            jobs.delete(key);
            job = undefined;
        }

        if (intent === "cancel") {
            if (job) {
                stopWorkers(job);
                if (job.manifest) {
                    const watchedKeys = await readWatchedYoutubeVideoKeys();
                    return buildSnapshot(job, job.manifest, watchedKeys, target);
                }
                jobs.delete(key);
            }
            return {
                playlistId: target.playlistId,
                status: "complete",
                ...(target.currentVideoId !== undefined && {
                    currentVideoId: target.currentVideoId,
                }),
                ...(target.currentIndex !== undefined && { currentIndex: target.currentIndex }),
                counts: {
                    discovered: 0,
                    estimated: 0,
                    watched: 0,
                    skipped: 0,
                    skipReasons: {},
                    truncated: false,
                },
                buckets: {
                    all: { itemCount: 0, estimatedCount: 0, fallbackCounts: {} },
                    remaining: { itemCount: 0, estimatedCount: 0, fallbackCounts: {} },
                },
            };
        }

        if (!job) {
            job = {
                key,
                playlistId: target.playlistId,
                av1Supported: message.av1Supported,
                status: "running",
                vodEstimates: new Map(),
                failedByVideoId: new Map(),
                liveVideoIds: new Set(),
                pendingIds: [],
                inFlight: false,
            };
            jobs.set(key, job);
        }

        const manifest = await initializeJob(job, message.html);

        if (intent === "resume" && job.status === "paused_rate_limited") {
            startWorkers(job);
        } else if (job.status === "running") {
            if (!job.inFlight && job.pendingIds.length > 0) {
                startWorkers(job);
            } else {
                renewLease(job);
            }
        }

        const watchedKeys = await readWatchedYoutubeVideoKeys();
        const snapshot = buildSnapshot(job, manifest, watchedKeys, target);

        if (snapshot.status === "complete" && snapshot.counts.estimated === 0) {
            const dominantCode = pickDominantFailureCode(snapshot.counts.skipReasons);
            throw new MediaEstimateError(
                dominantCode,
                "No estimable videos found in this playlist",
            );
        }

        return snapshot;
    };

    const dispose = () => {
        for (const job of jobs.values()) {
            stopWorkers(job);
        }
        jobs.clear();
    };

    return { handle, dispose };
}
