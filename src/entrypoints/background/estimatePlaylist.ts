import type {
    PlaylistEstimateSnapshot,
    PlaylistEstimateStatus,
    VodMediaEstimate,
} from "@app-types/platforms.types";
import type { EstimatePlaylistMessage, YoutubeContinuationRequest } from "@app-types/types";
import CONFIG from "@lib/constants";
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
const DEFAULT_POLL_INTERVAL_MS = 600;
const DEFAULT_IDLE_LEASE_MS = 4_000;
const DEFAULT_COMPLETED_TTL_MS = CONFIG.PLAYLIST_CACHE_TTL * 1000;
const MAX_CACHED_JOBS = 20;

export type PlaylistEstimatorOptions = {
    source?: YoutubePlaylistSourcePort;
    concurrency?: number;
    maxItems?: number;
    pollIntervalMs?: number;
    idleLeaseMs?: number;
    completedTtlMs?: number;
};

export type PlaylistEstimator = {
    handle(message: EstimatePlaylistMessage, tabId?: number): Promise<PlaylistEstimateSnapshot>;
    dispose(): void;
};

type ActivePlaylistJob = {
    key: string;
    playlistId: string;
    av1Supported?: boolean;
    status: Exclude<PlaylistEstimateStatus, "idle">;
    manifest?: CachedPlaylistManifest;
    discoveryPromise?: Promise<CachedPlaylistManifest>;
    vodEstimates: Map<string, VodMediaEstimate>;
    failedByVideoId: Map<string, MediaEstimateErrorCode>;
    liveVideoIds: Set<string>;
    pendingIds: string[];
    inFlight: boolean;
    resumeRequested?: boolean;
    abortController?: AbortController;
    discoveryAbortController?: AbortController;
    leaseTimer?: ReturnType<typeof setTimeout>;
    completedAt?: number;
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

export function createPlaylistEstimator(options: PlaylistEstimatorOptions = {}): PlaylistEstimator {
    const source =
        options.source ??
        createLiveYoutubePlaylistSource({
            fetchContinuationJson: fetchYoutubeContinuationViaTab,
        });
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
        job.resumeRequested = false;
        job.discoveryAbortController?.abort();
        job.discoveryAbortController = undefined;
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
                if (job.pendingIds.length > 0) jobs.delete(job.key);
            }
        }, idleLeaseMs);
    };

    const discoverManifest = async (
        job: ActivePlaylistJob,
        html: string | undefined,
        tabId: number | undefined,
    ): Promise<CachedPlaylistManifest> => {
        const cached = await getPlaylistManifestCache(job.playlistId);
        if (cached) return cached;

        const controller = new AbortController();
        job.discoveryAbortController = controller;
        const firstPage = await source.fetchFirstPage(job.playlistId, {
            html,
            signal: controller.signal,
        });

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
                        { signal: controller.signal, tabId },
                    );
                    if (nextPage.items.length === 0) {
                        if (
                            nextPage.continuationToken &&
                            !seenTokens.has(nextPage.continuationToken)
                        ) {
                            continuationToken = nextPage.continuationToken;
                            continue;
                        }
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
                } catch {
                    if (items.length > 0) {
                        truncated = true;
                        paginationFailed = true;
                        break;
                    }
                    throw new MediaEstimateError(
                        "unavailable",
                        "Could not fetch YouTube playlist items",
                    );
                }
            }
        } else if (continuationToken) {
            paginationFailed = true;
        }

        if (!truncated && continuationToken) {
            truncated = true;
            if (items.length < maxItems) paginationFailed = true;
        }
        if (items.length === 0) {
            throw new MediaEstimateError("no_formats", "Playlist contains no videos");
        }

        const manifest: CachedPlaylistManifest = {
            playlistId: job.playlistId,
            ...(firstPage.title !== undefined && { title: firstPage.title }),
            truncated,
            items,
        };
        if (!paginationFailed) {
            await savePlaylistManifestCache(job.playlistId, manifest);
        }
        return manifest;
    };

    const startWorkers = (job: ActivePlaylistJob) => {
        if (job.inFlight) {
            if (job.status === "paused_rate_limited" && job.pendingIds.length > 0) {
                job.resumeRequested = true;
                job.status = "running";
                renewLease(job);
            }
            return;
        }
        if (job.pendingIds.length === 0) {
            if (job.status === "running") {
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
                    // eslint-disable-next-line no-await-in-loop -- each worker processes one video at a time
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
            if (job.resumeRequested && jobs.get(job.key) === job && job.pendingIds.length > 0) {
                job.resumeRequested = false;
                startWorkers(job);
                return;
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

    const hydrateJobFromCache = async (
        job: ActivePlaylistJob,
        manifest: CachedPlaylistManifest,
    ): Promise<string[]> => {
        const candidateIds: string[] = [];
        const seen = new Set<string>();
        for (const item of manifest.items) {
            if (item.isPlayable === false) continue;
            if (item.isLive) {
                job.liveVideoIds.add(item.videoId);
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
                job.liveVideoIds.add(videoId);
            } else if (estimate.formats.length > 0) {
                job.vodEstimates.set(videoId, estimate);
            } else {
                job.failedByVideoId.set(videoId, "no_formats");
            }
        }
        return uncachedIds;
    };

    const initializeJob = (
        job: ActivePlaylistJob,
        html: string | undefined,
        tabId: number | undefined,
    ): Promise<CachedPlaylistManifest> => {
        if (job.manifest) return Promise.resolve(job.manifest);
        if (!job.discoveryPromise) {
            job.discoveryPromise = discoverManifest(job, html, tabId)
                .then(async (manifest) => {
                    if (jobs.get(job.key) !== job) return manifest;
                    const pendingIds = await hydrateJobFromCache(job, manifest);
                    if (jobs.get(job.key) !== job) return manifest;
                    job.manifest = manifest;
                    job.pendingIds = pendingIds;
                    if (pendingIds.length === 0) {
                        job.status = "complete";
                        job.completedAt = Date.now();
                    } else {
                        startWorkers(job);
                    }
                    return manifest;
                })
                .catch((err: unknown) => {
                    if (jobs.get(job.key) === job) jobs.delete(job.key);
                    throw err;
                });
        }
        return job.discoveryPromise;
    };

    const buildSnapshot = (
        job: ActivePlaylistJob,
        manifest: CachedPlaylistManifest,
    ): { snapshot: PlaylistEstimateSnapshot; dominantFailureCode: MediaEstimateErrorCode } => {
        const aggregated = aggregatePlaylistFormats(manifest.items, job.vodEstimates);
        let skipped = 0;
        const reasonCounts = new Map<MediaEstimateErrorCode, number>();
        const recordReason = (code: MediaEstimateErrorCode) => {
            skipped++;
            reasonCounts.set(code, (reasonCounts.get(code) ?? 0) + 1);
        };

        for (const item of manifest.items) {
            if (item.isPlayable === false) recordReason("unavailable");
            else if (item.isLive || job.liveVideoIds.has(item.videoId)) {
                recordReason("stream_offline");
            } else {
                const failedCode = job.failedByVideoId.get(item.videoId);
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
                status: job.status,
                ...(manifest.title !== undefined && { title: manifest.title }),
                durationSeconds: aggregated.durationSeconds,
                hasAudio: aggregated.hasAudio,
                ...(job.status === "running" && job.inFlight && { nextPollMs: pollIntervalMs }),
                counts: {
                    discovered: manifest.items.length,
                    estimated: aggregated.estimatedCount,
                    skipped,
                    truncated: manifest.truncated,
                },
                formats: aggregated.formats,
            },
        };
    };

    const pruneExpiredJobs = () => {
        const now = Date.now();
        for (const [k, existing] of jobs) {
            if (
                existing.status === "complete" &&
                existing.completedAt !== undefined &&
                now - existing.completedAt > completedTtlMs
            ) {
                jobs.delete(k);
            }
        }
        if (jobs.size > MAX_CACHED_JOBS) {
            for (const [k, existing] of jobs) {
                if (jobs.size <= MAX_CACHED_JOBS) break;
                if (existing.status !== "running") {
                    stopWorkers(existing);
                    jobs.delete(k);
                }
            }
        }
    };

    const handlePeek = async (
        playlistId: string,
        key: string,
        av1Supported: boolean | undefined,
        existingJob: ActivePlaylistJob | undefined,
    ): Promise<PlaylistEstimateSnapshot> => {
        if (existingJob) {
            if (existingJob.status === "running" && existingJob.inFlight) renewLease(existingJob);
            if (existingJob.manifest) {
                return buildSnapshot(existingJob, existingJob.manifest).snapshot;
            }
            return {
                ...buildIdleSnapshot(playlistId),
                status: "running",
                nextPollMs: pollIntervalMs,
            };
        }

        const cachedManifest = await getPlaylistManifestCache(playlistId);
        if (!cachedManifest) return buildIdleSnapshot(playlistId);

        const hydratedJob: ActivePlaylistJob = {
            key,
            playlistId,
            av1Supported,
            status: "complete",
            manifest: cachedManifest,
            vodEstimates: new Map(),
            failedByVideoId: new Map(),
            liveVideoIds: new Set(),
            pendingIds: [],
            inFlight: false,
            completedAt: Date.now(),
        };

        const uncachedIds = await hydrateJobFromCache(hydratedJob, cachedManifest);
        if (uncachedIds.length > 0 || hydratedJob.vodEstimates.size === 0) {
            return buildIdleSnapshot(playlistId, cachedManifest);
        }

        jobs.set(key, hydratedJob);
        return buildSnapshot(hydratedJob, cachedManifest).snapshot;
    };

    const handle = async (
        message: EstimatePlaylistMessage,
        tabId?: number,
    ): Promise<PlaylistEstimateSnapshot> => {
        const playlistId = extractYoutubePlaylistId(message.url);
        if (!playlistId) {
            throw new MediaEstimateError("unsupported_url", "Unsupported or non-playlist URL");
        }

        pruneExpiredJobs();
        const key = `${playlistId}:${message.av1Supported ? "av1" : "default"}`;
        const intent = message.intent ?? "poll";
        let job = jobs.get(key);

        if (intent === "peek") {
            return handlePeek(playlistId, key, message.av1Supported, job);
        }

        if (intent === "cancel") {
            if (!job) return buildIdleSnapshot(playlistId);
            const wasRunning = job.status === "running";
            stopWorkers(job);
            const snapshot = job.manifest
                ? buildSnapshot(job, job.manifest).snapshot
                : buildIdleSnapshot(playlistId);
            if (wasRunning || !job.manifest) jobs.delete(key);
            return snapshot;
        }

        if (!job) {
            job = {
                key,
                playlistId,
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

        const manifest = await initializeJob(job, message.html, tabId);
        if (jobs.get(key) !== job) {
            return buildSnapshot(job, manifest).snapshot;
        }

        if (intent === "resume" && job.status === "paused_rate_limited") {
            startWorkers(job);
        } else if (job.status === "running") {
            if (!job.inFlight && job.pendingIds.length > 0) startWorkers(job);
            else renewLease(job);
        }

        const { snapshot, dominantFailureCode } = buildSnapshot(job, manifest);
        if (snapshot.status === "complete" && snapshot.counts.estimated === 0) {
            jobs.delete(key);
            throw new MediaEstimateError(
                dominantFailureCode,
                "No estimable videos found in this playlist",
            );
        }

        return snapshot;
    };

    const dispose = () => {
        for (const job of jobs.values()) stopWorkers(job);
        jobs.clear();
    };

    return { handle, dispose };
}
