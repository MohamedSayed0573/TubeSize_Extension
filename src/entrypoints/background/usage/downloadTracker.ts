import { getTrackingEnabled } from "@shared/domain/trackingPolicy";

import { refreshUsageBadge } from "@/badge";
import {
    type DownloadCheckpoint,
    type DownloadCommitBatch,
    commitDownloadProgress,
    getDownloadCheckpoints,
} from "@/db";

import {
    type DownloadWebRequestCandidate,
    type ReconciledDownloadUpdate,
    collectDownloadUrls,
    createDownloadDedupIndex,
    getMatchingCheckpoint,
    reconcileDownloads,
    resolveDownloadOrigin,
} from "./downloadReconciler";

export const DOWNLOAD_POLL_INTERVAL_MS = 1_000;

interface TrackedDownload {
    checkpoint?: DownloadCheckpoint;
    polling: boolean;
    pendingCreate: boolean;
    /** Set by a clear or import until a commit moves the checkpoint past the old bytes. */
    skipNextCharge: boolean;
}

export interface DownloadApi {
    onCreated: Pick<typeof chrome.downloads.onCreated, "addListener" | "removeListener">;
    onChanged: Pick<typeof chrome.downloads.onChanged, "addListener" | "removeListener">;
    onErased?: Pick<typeof chrome.downloads.onErased, "addListener" | "removeListener">;
    search: (query: chrome.downloads.DownloadQuery) => Promise<chrome.downloads.DownloadItem[]>;
}

export interface DownloadTrackerDeps {
    downloads?: DownloadApi;
    isTrackingEnabled?: () => Promise<boolean> | boolean;
    commitProgress?: typeof commitDownloadProgress;
}

export interface DownloadTracker {
    isDownloadRequest(details: DownloadWebRequestCandidate): boolean;
    whenIdle(): Promise<void>;
    /**
     * Runs `replace` between download commits, then moves every checkpoint up to the
     * bytes already received so they are not charged on top of the replaced usage.
     */
    replaceUsage(replace: () => Promise<void>): Promise<void>;
    dispose(): void;
}

export function createDownloadTracker(deps: DownloadTrackerDeps): DownloadTracker {
    const downloads: DownloadApi = deps.downloads ?? chrome.downloads;
    const isTrackingEnabled = deps.isTrackingEnabled ?? getTrackingEnabled;
    const persistProgress = deps.commitProgress ?? commitDownloadProgress;

    const tracked = new Map<number, TrackedDownload>();
    const dedupIndex = createDownloadDedupIndex();

    let pollTimerId: ReturnType<typeof setInterval> | undefined;
    let pollQueued = false;
    let isDisposed = false;
    let operationQueue: Promise<void> = Promise.resolve();

    function getOrCreateTracked(id: number): TrackedDownload {
        let entry = tracked.get(id);
        if (!entry) {
            entry = { polling: false, pendingCreate: false, skipNextCharge: false };
            tracked.set(id, entry);
        }
        return entry;
    }

    function pruneTracked(id: number) {
        const entry = tracked.get(id);
        if (!entry) return;
        if (
            !entry.checkpoint &&
            !entry.polling &&
            !entry.pendingCreate &&
            !dedupIndex.hasUrls(id)
        ) {
            tracked.delete(id);
        }
    }

    function applyUpdates(updates: ReadonlyArray<ReconciledDownloadUpdate>) {
        for (const update of updates) {
            if (update.kind === "remove") {
                tracked.delete(update.id);
                dedupIndex.remove(update.id);
                continue;
            }

            const entry = getOrCreateTracked(update.id);
            entry.checkpoint = update.checkpoint;
            entry.pendingCreate = false;
            entry.skipNextCharge = false;
            entry.polling = update.polling;

            if (update.urlAction === "track") {
                dedupIndex.addUrls(update.id, update.urls);
            } else {
                dedupIndex.markFinished(update.id, update.urls);
                pruneTracked(update.id);
            }
        }
    }

    function isDownloadRequest(details: DownloadWebRequestCandidate): boolean {
        if (isDisposed) return false;
        return dedupIndex.matchRequest(details);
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
        const hasUsage = Object.keys(batch.usage).length > 0;
        if (!hasUsage && batch.upserts.length === 0 && batch.deletes.length === 0) {
            return true;
        }

        try {
            await persistProgress(batch);
        } catch (err) {
            console.error("Failed to commit download progress:", err);
            return false;
        }

        if (hasUsage && !isDisposed) {
            try {
                await refreshUsageBadge();
            } catch (err) {
                console.error("Failed to refresh usage badge:", err);
            }
        }
        return !isDisposed;
    }

    async function reconcile(
        items: ReadonlyArray<chrome.downloads.DownloadItem>,
        removedIds: ReadonlyArray<number>,
        baselineIfNew: "zero" | "received",
    ) {
        const trackingEnabled = await isTrackingEnabled();
        if (isDisposed) return;

        const checkpoints = new Map<number, DownloadCheckpoint>();
        const pendingCreateIds = new Set<number>();
        const unchargedIds = new Set<number>();
        for (const [id, entry] of tracked) {
            if (entry.checkpoint) checkpoints.set(id, entry.checkpoint);
            if (entry.pendingCreate) pendingCreateIds.add(id);
            if (entry.skipNextCharge) unchargedIds.add(id);
        }

        const { batch, updates } = reconcileDownloads({
            items,
            removedIds,
            checkpoints,
            pendingCreateIds,
            unchargedIds,
            trackingEnabled,
            baselineIfNew,
        });

        if (isDisposed || !(await commitBatch(batch))) {
            syncPolling();
            return;
        }

        if (isDisposed) return;
        applyUpdates(updates);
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
            if (!item || !getMatchingCheckpoint(checkpoint, item.startTime)) {
                if (!item || checkpoint) {
                    removedIds.push(id);
                    continue;
                }
            }
            if (item.state === "in_progress") continue;
            itemsToReconcile.push(item);
        }

        await reconcile(itemsToReconcile, removedIds, "received");
    }

    async function replaceUsage(replace: () => Promise<void>): Promise<void> {
        const previous = operationQueue;
        const replaced = (async () => {
            await previous;
            await replace();
            for (const entry of tracked.values()) entry.skipNextCharge = true;
        })();
        enqueue(async () => {
            await replaced;
            await syncActiveAndTracked(Array.from(tracked.keys()));
        });
        const checkpointsMoved = operationQueue;
        await replaced;
        await checkpointsMoved;
    }

    async function hydrate() {
        let stored: DownloadCheckpoint[];
        try {
            stored = await getDownloadCheckpoints();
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
            entry?.polling ||
            entry?.pendingCreate ||
            getMatchingCheckpoint(entry?.checkpoint, item.startTime) !== undefined;
        const isActivating =
            delta.state?.current === "in_progress" || delta.paused?.current === false;
        if (!isTracked && !isActivating) return;

        await reconcile([item], [], "received");
    }

    const onCreated = (item: chrome.downloads.DownloadItem) => {
        if (isDisposed || !resolveDownloadOrigin(item)) return;
        const entry = getOrCreateTracked(item.id);
        entry.pendingCreate = true;
        dedupIndex.addUrls(item.id, [item.finalUrl, item.url]);
        enqueue(async () => {
            if (!tracked.get(item.id)?.pendingCreate) return;
            const found = await safeSearch({ id: item.id });
            const current = found?.[0] ?? item;
            await reconcile([current], [], "zero");
        });
    };

    const onChanged = (delta: chrome.downloads.DownloadDelta) => {
        if (isDisposed) return;
        const updatedUrls = collectDownloadUrls([delta.finalUrl?.current, delta.url?.current]);
        if (updatedUrls.length > 0 && tracked.has(delta.id)) {
            dedupIndex.addUrls(delta.id, updatedUrls);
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
        replaceUsage,
        dispose() {
            if (isDisposed) return;
            isDisposed = true;
            stopPolling();
            tracked.clear();
            dedupIndex.clear();
            downloads.onCreated.removeListener(onCreated);
            downloads.onChanged.removeListener(onChanged);
            downloads.onErased?.removeListener(onErased);
        },
    };
}
