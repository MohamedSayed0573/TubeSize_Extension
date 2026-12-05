import type { Origin } from "@app-types/types";
import { toOrigin } from "@lib/domain";

import {
    type DownloadCheckpoint,
    type DownloadCommitBatch,
    MAX_SAFE_BYTES,
    addSafeBytes,
    getDownloadCheckpoints,
} from "@/db";

import { isExtensionUrl } from "./ingestion";

export const DOWNLOAD_POLL_INTERVAL_MS = 1_000;
export const DOWNLOAD_DEDUP_FINISHED_TTL_MS = 2_000;
const MAX_HYDRATE_RETRIES = 3;
const MAX_RECENT_FINISHED = 256;
const CONTENT_DISPOSITION_HEADER = "content-disposition";
const ATTACHMENT_DISPOSITION_RE = /^\s*attachment(?:\s*;|\s*$)/i;

type WebRequestCandidate = Pick<chrome.webRequest.OnCompletedDetails, "url" | "type">;

interface ActiveDownloadEntry {
    urls: Set<string>;
    matched: boolean;
}

export interface DownloadApi {
    onCreated: Pick<typeof chrome.downloads.onCreated, "addListener" | "removeListener">;
    onChanged: Pick<typeof chrome.downloads.onChanged, "addListener" | "removeListener">;
    onErased?: Pick<typeof chrome.downloads.onErased, "addListener" | "removeListener">;
    search: (query: chrome.downloads.DownloadQuery) => Promise<chrome.downloads.DownloadItem[]>;
}

export interface DownloadTrackerDeps {
    downloads?: DownloadApi;
    loadCheckpoints?: () => Promise<DownloadCheckpoint[]>;
    commitBatch: (
        batch: DownloadCommitBatch,
        shouldRefreshBadge?: () => boolean,
    ) => Promise<boolean>;
}

export interface DownloadTracker {
    readonly activeCount: number;
    readonly isPolling: boolean;
    isDownloadRequest(details: WebRequestCandidate): boolean;
    whenIdle(): Promise<void>;
    dispose(): void;
}

type DownloadOriginSource = Pick<chrome.downloads.DownloadItem, "url" | "referrer"> & {
    finalUrl?: string;
};

function toWebOrigin(url: string | undefined): Origin | undefined {
    if (!url) return undefined;
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
        return toOrigin(parsed.origin);
    } catch {
        return undefined;
    }
}

function sanitizeBytes(value: number | undefined): number {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
    return Math.min(Math.floor(value), MAX_SAFE_BYTES);
}

function computeDelta(received: number, prior: number): number {
    return received < prior ? received : received - prior;
}

function resolveDownloadOrigin(item: DownloadOriginSource): Origin | undefined {
    const targetOrigin = toWebOrigin(item.finalUrl) ?? toWebOrigin(item.url);
    if (!targetOrigin || isExtensionUrl(item.referrer)) return undefined;
    return toWebOrigin(item.referrer) ?? targetOrigin;
}

function isCandidateType(type: WebRequestCandidate["type"]): boolean {
    return type === "main_frame" || type === "sub_frame" || type === "other";
}

function collectUrls(urls: ReadonlyArray<string | undefined>): string[] {
    const out: string[] = [];
    for (const url of urls) {
        if (typeof url === "string" && url.length > 0 && !out.includes(url)) {
            out.push(url);
        }
    }
    return out;
}

export function isAttachmentNavigation(
    details: Pick<chrome.webRequest.OnCompletedDetails, "type" | "responseHeaders">,
): boolean {
    if (!isCandidateType(details.type)) return false;
    return (
        details.responseHeaders?.some(
            (candidate) =>
                candidate.name.toLowerCase() === CONTENT_DISPOSITION_HEADER &&
                typeof candidate.value === "string" &&
                ATTACHMENT_DISPOSITION_RE.test(candidate.value),
        ) ?? false
    );
}

export function createDownloadTracker(deps: DownloadTrackerDeps): DownloadTracker {
    const downloads: DownloadApi = deps.downloads ?? chrome.downloads;
    const loadCheckpoints = deps.loadCheckpoints ?? getDownloadCheckpoints;

    const checkpoints = new Map<number, DownloadCheckpoint>();
    const pollingIds = new Set<number>();
    const createdIds = new Set<number>();
    const activeDownloads = new Map<number, ActiveDownloadEntry>();
    const recentlyFinished = new Map<string, number>();

    let pollTimerId: ReturnType<typeof setInterval> | undefined;
    let hydrateRetryTimerId: ReturnType<typeof setTimeout> | undefined;
    let hydrateRetries = 0;
    let pollQueued = false;
    let isDisposed = false;
    let operationQueue: Promise<void> = Promise.resolve();

    function pruneFinished(currentTime: number) {
        for (const [url, expiresAt] of recentlyFinished) {
            if (expiresAt <= currentTime) recentlyFinished.delete(url);
        }
    }

    function trackDedupUrls(downloadId: number, urls: ReadonlyArray<string | undefined>) {
        if (isDisposed) return;
        const cleanUrls = collectUrls(urls);
        if (cleanUrls.length === 0) return;

        let entry = activeDownloads.get(downloadId);
        if (!entry) {
            entry = { urls: new Set<string>(), matched: false };
            activeDownloads.set(downloadId, entry);
        }
        for (const url of cleanUrls) entry.urls.add(url);
    }

    function finishDedupUrls(downloadId: number, urls: ReadonlyArray<string | undefined> = []) {
        const active = activeDownloads.get(downloadId);
        activeDownloads.delete(downloadId);
        if (isDisposed) return;

        const allUrls = collectUrls([...(active?.urls ?? []), ...urls]);
        if (allUrls.length === 0 || active?.matched) return;

        const currentTime = Date.now();
        pruneFinished(currentTime);
        const expiresAt = currentTime + DOWNLOAD_DEDUP_FINISHED_TTL_MS;
        for (const url of allUrls) {
            recentlyFinished.delete(url);
            recentlyFinished.set(url, expiresAt);
        }
        while (recentlyFinished.size > MAX_RECENT_FINISHED) {
            const oldest = recentlyFinished.keys().next().value;
            if (oldest === undefined) break;
            recentlyFinished.delete(oldest);
        }
    }

    function isDownloadRequest(details: WebRequestCandidate): boolean {
        if (isDisposed || !isCandidateType(details.type)) return false;

        for (const entry of activeDownloads.values()) {
            if (entry.urls.has(details.url)) {
                entry.matched = true;
                return true;
            }
        }

        pruneFinished(Date.now());
        return recentlyFinished.delete(details.url);
    }

    function enqueue(task: () => Promise<void>) {
        const previous = operationQueue;
        operationQueue = (async () => {
            await previous;
            if (isDisposed) return;
            try {
                await task();
            } catch (err) {
                console.error("Download tracking operation failed:", err);
            }
        })();
    }

    function stopPolling() {
        if (pollTimerId === undefined) return;
        clearInterval(pollTimerId);
        pollTimerId = undefined;
    }

    function syncPolling() {
        if (isDisposed || (pollingIds.size === 0 && createdIds.size === 0)) {
            stopPolling();
            return;
        }
        if (pollTimerId !== undefined) return;
        pollTimerId = setInterval(() => {
            if (pollQueued || isDisposed) return;
            pollQueued = true;
            enqueue(async () => {
                try {
                    const tracked = new Set([...pollingIds, ...createdIds]);
                    await syncActiveAndTracked(Array.from(tracked));
                } finally {
                    pollQueued = false;
                }
            });
        }, DOWNLOAD_POLL_INTERVAL_MS);
    }

    function getMatchingCheckpoint(
        item: Pick<chrome.downloads.DownloadItem, "id" | "startTime">,
    ): DownloadCheckpoint | undefined {
        const stored = checkpoints.get(item.id);
        if (!stored) return undefined;
        if (stored.startTime && item.startTime && stored.startTime !== item.startTime) {
            return undefined;
        }
        return stored;
    }

    async function safeSearch(
        query: chrome.downloads.DownloadQuery,
    ): Promise<chrome.downloads.DownloadItem[] | undefined> {
        try {
            return await downloads.search(query);
        } catch (err) {
            console.error("Failed to query browser downloads:", err);
            return undefined;
        }
    }

    async function commitBatch(batch: DownloadCommitBatch): Promise<boolean> {
        if (isDisposed) return false;
        const committed = await deps.commitBatch(batch, () => !isDisposed);
        return !isDisposed && committed;
    }

    async function reconcile(
        items: ReadonlyArray<chrome.downloads.DownloadItem>,
        removedIds: ReadonlyArray<number>,
        baselineIfNew: "zero" | "received",
    ) {
        const batch: DownloadCommitBatch = { usage: {}, upserts: [], deletes: [] };
        const nextCheckpoints = new Map<number, DownloadCheckpoint>();
        const deletedCheckpoints = new Set<number>();
        const postCommit: Array<() => void> = [];

        for (const item of items) {
            const origin = resolveDownloadOrigin(item);
            const existing = getMatchingCheckpoint(item);
            const urls = collectUrls([item.finalUrl, item.url]);

            if (!origin) {
                if (checkpoints.has(item.id)) {
                    batch.deletes.push(item.id);
                    deletedCheckpoints.add(item.id);
                }
                postCommit.push(() => {
                    pollingIds.delete(item.id);
                    createdIds.delete(item.id);
                    activeDownloads.delete(item.id);
                });
                continue;
            }

            const received = sanitizeBytes(item.bytesReceived);
            const prior = existing
                ? existing.bytesReceived
                : baselineIfNew === "zero" || createdIds.has(item.id)
                  ? 0
                  : received;
            const delta = computeDelta(received, prior);
            if (delta > 0) {
                batch.usage[origin] = addSafeBytes(batch.usage[origin] ?? 0, delta);
            }

            const shouldPoll = item.state === "in_progress" && !item.paused;
            const shouldKeepCheckpoint =
                item.state === "in_progress" || (item.state === "interrupted" && item.canResume);

            if (shouldKeepCheckpoint) {
                const checkpoint: DownloadCheckpoint = {
                    id: item.id,
                    startTime: item.startTime ?? existing?.startTime ?? "",
                    bytesReceived: received,
                };
                if (
                    !existing ||
                    existing.bytesReceived !== checkpoint.bytesReceived ||
                    existing.startTime !== checkpoint.startTime
                ) {
                    batch.upserts.push(checkpoint);
                    nextCheckpoints.set(item.id, checkpoint);
                }
            } else if (checkpoints.has(item.id)) {
                batch.deletes.push(item.id);
                deletedCheckpoints.add(item.id);
            }

            postCommit.push(() => {
                createdIds.delete(item.id);
                if (shouldPoll) {
                    pollingIds.add(item.id);
                    trackDedupUrls(item.id, urls);
                } else {
                    pollingIds.delete(item.id);
                    if (item.state === "complete" || item.state === "interrupted") {
                        finishDedupUrls(item.id, urls);
                    } else {
                        activeDownloads.delete(item.id);
                    }
                }
            });
        }

        for (const id of removedIds) {
            if (checkpoints.has(id)) {
                batch.deletes.push(id);
                deletedCheckpoints.add(id);
            }
            postCommit.push(() => {
                pollingIds.delete(id);
                createdIds.delete(id);
                activeDownloads.delete(id);
            });
        }

        if (isDisposed || !(await commitBatch(batch))) {
            syncPolling();
            return false;
        }

        if (isDisposed) return false;

        for (const [id, checkpoint] of nextCheckpoints) checkpoints.set(id, checkpoint);
        for (const id of deletedCheckpoints) checkpoints.delete(id);
        for (const apply of postCommit) apply();
        syncPolling();
        return true;
    }

    async function syncActiveAndTracked(trackedIds: ReadonlyArray<number>): Promise<boolean> {
        const inProgress = await safeSearch({ state: "in_progress" });
        if (!inProgress) return false;

        const itemsToReconcile: chrome.downloads.DownloadItem[] = [];
        const removedIds: number[] = [];
        const seenInProgress = new Set<number>();
        let allSearchesSucceeded = true;

        for (const item of inProgress) {
            seenInProgress.add(item.id);
            itemsToReconcile.push(item);
        }

        const missingIds = trackedIds.filter((id) => !seenInProgress.has(id));
        const searchResults = await Promise.all(
            missingIds.map(async (id) => ({ id, found: await safeSearch({ id }) })),
        );

        for (const { id, found } of searchResults) {
            if (!found) {
                allSearchesSucceeded = false;
                continue;
            }

            const [item] = found;
            const checkpoint = checkpoints.get(id);
            if (
                !item ||
                (checkpoint?.startTime && item.startTime && checkpoint.startTime !== item.startTime)
            ) {
                removedIds.push(id);
                continue;
            }
            if (item.state === "in_progress") continue;
            itemsToReconcile.push(item);
        }

        const committed = await reconcile(itemsToReconcile, removedIds, "received");
        return allSearchesSucceeded && committed;
    }

    function scheduleHydrateRetry() {
        if (
            isDisposed ||
            hydrateRetryTimerId !== undefined ||
            hydrateRetries >= MAX_HYDRATE_RETRIES
        ) {
            return;
        }
        hydrateRetries += 1;
        hydrateRetryTimerId = setTimeout(() => {
            hydrateRetryTimerId = undefined;
            if (isDisposed) return;
            enqueue(hydrate);
        }, DOWNLOAD_POLL_INTERVAL_MS);
    }

    async function hydrate() {
        let stored: DownloadCheckpoint[];
        try {
            stored = await loadCheckpoints();
        } catch (err) {
            console.error("Failed to load download checkpoints:", err);
            scheduleHydrateRetry();
            return;
        }
        for (const checkpoint of stored) {
            if (!checkpoints.has(checkpoint.id)) {
                checkpoints.set(checkpoint.id, checkpoint);
            }
        }
        const synced = await syncActiveAndTracked(Array.from(checkpoints.keys()));
        if (!synced) scheduleHydrateRetry();
    }

    async function handleChanged(delta: chrome.downloads.DownloadDelta) {
        const found = await safeSearch({ id: delta.id });
        if (!found) return;

        const [item] = found;
        if (!item) {
            if (checkpoints.has(delta.id) || pollingIds.has(delta.id) || createdIds.has(delta.id)) {
                await reconcile([], [delta.id], "received");
            }
            return;
        }

        const isTracked =
            pollingIds.has(item.id) ||
            getMatchingCheckpoint(item) !== undefined ||
            createdIds.has(item.id);
        const isActivating =
            delta.state?.current === "in_progress" || delta.paused?.current === false;
        if (!isTracked && !isActivating) return;

        await reconcile([item], [], "received");
    }

    const onCreated = (item: chrome.downloads.DownloadItem) => {
        if (isDisposed || !resolveDownloadOrigin(item)) return;
        trackDedupUrls(item.id, collectUrls([item.finalUrl, item.url]));
        createdIds.add(item.id);
        enqueue(async () => {
            if (!createdIds.has(item.id)) return;
            const found = await safeSearch({ id: item.id });
            const current = found?.[0] ?? item;
            await reconcile([current], [], "zero");
        });
    };

    const onChanged = (delta: chrome.downloads.DownloadDelta) => {
        if (isDisposed) return;
        const updatedUrls = collectUrls([delta.finalUrl?.current, delta.url?.current]);
        if (
            updatedUrls.length > 0 &&
            (pollingIds.has(delta.id) || checkpoints.has(delta.id) || createdIds.has(delta.id))
        ) {
            trackDedupUrls(delta.id, updatedUrls);
        }

        const nextState = delta.state?.current;
        if (
            nextState === "complete" ||
            nextState === "interrupted" ||
            nextState === "in_progress" ||
            delta.paused?.current !== undefined ||
            delta.canResume?.current === false ||
            updatedUrls.length > 0
        ) {
            enqueue(() => handleChanged(delta));
        }
    };

    const onErased = (downloadId: number) => {
        if (isDisposed) return;
        enqueue(async () => {
            if (
                !checkpoints.has(downloadId) &&
                !pollingIds.has(downloadId) &&
                !createdIds.has(downloadId)
            ) {
                return;
            }
            await reconcile([], [downloadId], "received");
        });
    };

    downloads.onCreated.addListener(onCreated);
    downloads.onChanged.addListener(onChanged);
    downloads.onErased?.addListener(onErased);
    enqueue(hydrate);

    return {
        get activeCount() {
            return pollingIds.size;
        },
        get isPolling() {
            return pollTimerId !== undefined;
        },
        isDownloadRequest,
        whenIdle() {
            return operationQueue;
        },
        dispose() {
            if (isDisposed) return;
            isDisposed = true;
            stopPolling();
            if (hydrateRetryTimerId !== undefined) {
                clearTimeout(hydrateRetryTimerId);
                hydrateRetryTimerId = undefined;
            }
            activeDownloads.clear();
            recentlyFinished.clear();
            downloads.onCreated.removeListener(onCreated);
            downloads.onChanged.removeListener(onChanged);
            downloads.onErased?.removeListener(onErased);
        },
    };
}
