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
import type { BackgroundTrackingPolicy } from "./trackingPolicy";

export const DOWNLOAD_POLL_INTERVAL_MS = 1_000;
export const DOWNLOAD_DEDUP_FINISHED_TTL_MS = 2_000;
const MAX_RECENT_FINISHED = 256;
const CONTENT_DISPOSITION_HEADER = "content-disposition";
const ATTACHMENT_DISPOSITION_RE = /^\s*attachment(?:\s*;|\s*$)/i;

type WebRequestCandidate = Pick<chrome.webRequest.OnCompletedDetails, "url" | "type">;

interface TrackedDownload {
    checkpoint?: DownloadCheckpoint;
    polling: boolean;
    pendingCreate: boolean;
    urls: Set<string>;
    matchedWebRequest: boolean;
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
    trackingPolicy?: Pick<BackgroundTrackingPolicy, "ensureLoaded" | "evaluate">;
}

export interface DownloadTracker {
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
    const trackingPolicy = deps.trackingPolicy;

    const tracked = new Map<number, TrackedDownload>();
    const recentlyFinished = new Map<string, number>();

    let pollTimerId: ReturnType<typeof setInterval> | undefined;
    let pollQueued = false;
    let isDisposed = false;
    let operationQueue: Promise<void> = Promise.resolve();

    function getOrCreateTracked(id: number): TrackedDownload {
        let entry = tracked.get(id);
        if (!entry) {
            entry = {
                polling: false,
                pendingCreate: false,
                urls: new Set<string>(),
                matchedWebRequest: false,
            };
            tracked.set(id, entry);
        }
        return entry;
    }

    function pruneTracked(id: number) {
        const entry = tracked.get(id);
        if (!entry) return;
        if (!entry.checkpoint && !entry.polling && !entry.pendingCreate && entry.urls.size === 0) {
            tracked.delete(id);
        }
    }

    function pruneFinished(currentTime: number) {
        for (const [url, expiresAt] of recentlyFinished) {
            if (expiresAt <= currentTime) recentlyFinished.delete(url);
        }
    }

    function addTrackedUrls(id: number, urls: ReadonlyArray<string | undefined>) {
        if (isDisposed) return;
        const cleanUrls = collectUrls(urls);
        if (cleanUrls.length === 0) return;

        const entry = getOrCreateTracked(id);
        for (const url of cleanUrls) entry.urls.add(url);
    }

    function markFinishedUrls(id: number, urls: ReadonlyArray<string | undefined> = []) {
        const entry = tracked.get(id);
        const existingUrls = entry ? [...entry.urls] : [];
        const alreadyMatched = entry?.matchedWebRequest ?? false;
        if (entry) {
            entry.urls.clear();
            entry.matchedWebRequest = false;
            pruneTracked(id);
        }
        if (isDisposed || alreadyMatched) return;

        const allUrls = collectUrls([...existingUrls, ...urls]);
        if (allUrls.length === 0) return;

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

        for (const entry of tracked.values()) {
            if (entry.urls.has(details.url)) {
                entry.matchedWebRequest = true;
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

    function getActivePollIds(): number[] {
        const ids: number[] = [];
        for (const [id, entry] of tracked) {
            if (entry.polling || entry.pendingCreate) ids.push(id);
        }
        return ids;
    }

    function syncPolling() {
        if (isDisposed || getActivePollIds().length === 0) {
            stopPolling();
            return;
        }
        if (pollTimerId !== undefined) return;
        pollTimerId = setInterval(() => {
            if (pollQueued || isDisposed) return;
            pollQueued = true;
            enqueue(async () => {
                try {
                    await syncActiveAndTracked(getActivePollIds());
                } finally {
                    pollQueued = false;
                }
            });
        }, DOWNLOAD_POLL_INTERVAL_MS);
    }

    function getMatchingCheckpoint(
        item: Pick<chrome.downloads.DownloadItem, "id" | "startTime">,
    ): DownloadCheckpoint | undefined {
        const stored = tracked.get(item.id)?.checkpoint;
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
        await trackingPolicy?.ensureLoaded();

        const batch: DownloadCommitBatch = { usage: {}, upserts: [], deletes: [] };
        const postCommit: Array<() => void> = [];

        for (const item of items) {
            const origin = resolveDownloadOrigin(item);
            const current = tracked.get(item.id);
            const existing = getMatchingCheckpoint(item);
            const urls = collectUrls([item.finalUrl, item.url]);

            if (!origin) {
                if (current?.checkpoint) batch.deletes.push(item.id);
                postCommit.push(() => tracked.delete(item.id));
                continue;
            }

            const received = sanitizeBytes(item.bytesReceived);
            const prior = existing
                ? existing.bytesReceived
                : baselineIfNew === "zero" || current?.pendingCreate
                  ? 0
                  : received;
            const delta = computeDelta(received, prior);
            const shouldCountUsage =
                !trackingPolicy || trackingPolicy.evaluate(origin).status === "track";
            if (delta > 0 && shouldCountUsage) {
                batch.usage[origin] = addSafeBytes(batch.usage[origin] ?? 0, delta);
            }

            const shouldPoll = item.state === "in_progress" && !item.paused;
            const shouldKeepCheckpoint =
                item.state === "in_progress" || (item.state === "interrupted" && item.canResume);

            let nextCheckpoint: DownloadCheckpoint | undefined;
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
                }
                nextCheckpoint = checkpoint;
            } else if (current?.checkpoint) {
                batch.deletes.push(item.id);
            }

            postCommit.push(() => {
                const entry = getOrCreateTracked(item.id);
                entry.checkpoint = nextCheckpoint;
                entry.pendingCreate = false;
                entry.polling = shouldPoll;
                if (shouldPoll) {
                    addTrackedUrls(item.id, urls);
                } else if (item.state === "complete" || item.state === "interrupted") {
                    markFinishedUrls(item.id, urls);
                } else {
                    entry.urls.clear();
                    entry.matchedWebRequest = false;
                    pruneTracked(item.id);
                }
            });
        }

        for (const id of removedIds) {
            if (tracked.get(id)?.checkpoint) batch.deletes.push(id);
            postCommit.push(() => tracked.delete(id));
        }

        if (isDisposed || !(await commitBatch(batch))) {
            syncPolling();
            return;
        }

        if (isDisposed) return;

        for (const apply of postCommit) apply();
        syncPolling();
    }

    async function syncActiveAndTracked(trackedIds: ReadonlyArray<number>) {
        const inProgress = await safeSearch({ state: "in_progress" });
        if (!inProgress) return;

        const itemsToReconcile: chrome.downloads.DownloadItem[] = [];
        const removedIds: number[] = [];
        const seenInProgress = new Set<number>();

        for (const item of inProgress) {
            seenInProgress.add(item.id);
            itemsToReconcile.push(item);
        }

        const missingIds = trackedIds.filter((id) => !seenInProgress.has(id));
        const searchResults = await Promise.all(
            missingIds.map(async (id) => ({ id, found: await safeSearch({ id }) })),
        );

        for (const { id, found } of searchResults) {
            if (!found) continue;

            const [item] = found;
            const checkpoint = tracked.get(id)?.checkpoint;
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

        await reconcile(itemsToReconcile, removedIds, "received");
    }

    async function hydrate() {
        let stored: DownloadCheckpoint[];
        try {
            stored = await loadCheckpoints();
        } catch (err) {
            console.error("Failed to load download checkpoints:", err);
            return;
        }
        for (const checkpoint of stored) {
            const entry = getOrCreateTracked(checkpoint.id);
            entry.checkpoint ??= checkpoint;
        }
        await syncActiveAndTracked(Array.from(tracked.keys()));
    }

    async function handleChanged(delta: chrome.downloads.DownloadDelta) {
        const found = await safeSearch({ id: delta.id });
        if (!found) return;

        const [item] = found;
        if (!item) {
            if (tracked.has(delta.id)) await reconcile([], [delta.id], "received");
            return;
        }

        const entry = tracked.get(item.id);
        const isTracked =
            entry?.polling || entry?.pendingCreate || getMatchingCheckpoint(item) !== undefined;
        const isActivating =
            delta.state?.current === "in_progress" || delta.paused?.current === false;
        if (!isTracked && !isActivating) return;

        await reconcile([item], [], "received");
    }

    const onCreated = (item: chrome.downloads.DownloadItem) => {
        if (isDisposed || !resolveDownloadOrigin(item)) return;
        const entry = getOrCreateTracked(item.id);
        entry.pendingCreate = true;
        addTrackedUrls(item.id, [item.finalUrl, item.url]);
        enqueue(async () => {
            if (!tracked.get(item.id)?.pendingCreate) return;
            const found = await safeSearch({ id: item.id });
            const current = found?.[0] ?? item;
            await reconcile([current], [], "zero");
        });
    };

    const onChanged = (delta: chrome.downloads.DownloadDelta) => {
        if (isDisposed) return;
        const updatedUrls = collectUrls([delta.finalUrl?.current, delta.url?.current]);
        if (updatedUrls.length > 0 && tracked.has(delta.id)) {
            addTrackedUrls(delta.id, updatedUrls);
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
            if (!tracked.has(downloadId)) return;
            await reconcile([], [downloadId], "received");
        });
    };

    downloads.onCreated.addListener(onCreated);
    downloads.onChanged.addListener(onChanged);
    downloads.onErased?.addListener(onErased);
    enqueue(hydrate);

    return {
        isDownloadRequest,
        whenIdle() {
            return operationQueue;
        },
        dispose() {
            if (isDisposed) return;
            isDisposed = true;
            stopPolling();
            tracked.clear();
            recentlyFinished.clear();
            downloads.onCreated.removeListener(onCreated);
            downloads.onChanged.removeListener(onChanged);
            downloads.onErased?.removeListener(onErased);
        },
    };
}
