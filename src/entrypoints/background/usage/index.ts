import {
    type OptionalPermissionsApi,
    hasOptionalPermission,
    watchOptionalPermission,
} from "@lib/optionalPermissions";
import type { ParsedPlatformMedia } from "@lib/platformUrl";
import { getTrackingEnabled, watchTrackingEnabled } from "@lib/trackingPolicy";

import { refreshUsageBadge } from "@/badge";
import {
    clearDownloadCheckpoints,
    type commitDownloadProgress,
    type commitUsageBatch,
    type getDownloadCheckpoints,
} from "@/db";

import { DOWNLOAD_DEDUP_FINISHED_TTL_MS } from "./downloadReconciler";
import {
    DOWNLOAD_POLL_INTERVAL_MS,
    type DownloadApi,
    type DownloadTracker,
    createDownloadTracker,
} from "./downloadTracker";
import { USAGE_FLUSH_INTERVAL_MS, createUsageIngestion, isExtensionUrl } from "./ingestion";
import {
    type CompletedRequestDetails,
    type GetFrameFn,
    startWebRequestTracking,
} from "./webRequest";

export {
    DOWNLOAD_DEDUP_FINISHED_TTL_MS,
    DOWNLOAD_POLL_INTERVAL_MS,
    USAGE_FLUSH_INTERVAL_MS,
    isExtensionUrl,
};
export type { CompletedRequestDetails, DownloadApi };

export interface UsageTrackerDeps {
    recordMetadata?: (media: ParsedPlatformMedia, url: string) => Promise<void>;
    getFrame?: GetFrameFn | null;
    downloads?: DownloadApi | null;
    permissions?: OptionalPermissionsApi;
    commitUsageBatch?: typeof commitUsageBatch;
    commitDownloadProgress?: typeof commitDownloadProgress;
    getDownloadCheckpoints?: typeof getDownloadCheckpoints;
    refreshBadge?: () => Promise<void>;
}

export interface UsageTracker {
    readonly hasPendingUsage: boolean;
    start(): () => void;
    recordSenderUsage(sender: chrome.runtime.MessageSender, bytes: unknown): Promise<null>;
    flush(): Promise<void>;
    whenDownloadsIdle(): Promise<void>;
}

export function createUsageTracker(deps: UsageTrackerDeps = {}): UsageTracker {
    const refreshBadge = deps.refreshBadge ?? refreshUsageBadge;

    let trackingEnabled: boolean | undefined;
    const isTrackingEnabled = () => trackingEnabled ?? getTrackingEnabled();

    const ingestion = createUsageIngestion({
        recordMetadata: deps.recordMetadata,
        isTrackingEnabled,
        commitBatch: deps.commitUsageBatch,
        refreshBadge,
    });

    let activeDownloadTracker: DownloadTracker | undefined;
    let downloadsReadyPromise: Promise<void> | undefined;
    let stopTracking: (() => void) | undefined;

    function start(): () => void {
        if (stopTracking) return stopTracking;

        let isStopped = false;
        trackingEnabled = undefined;

        const stopTrackingWatch = watchTrackingEnabled((enabled) => {
            trackingEnabled = enabled;
            void (async () => {
                if (!enabled && ingestion.hasPendingUsage) {
                    await ingestion.flush().catch((err) => {
                        console.error("Failed to flush usage before pause:", err);
                    });
                }
                await refreshBadge().catch((err) => {
                    console.error("Failed to refresh usage badge:", err);
                });
            })();
        });

        void (async () => {
            try {
                const enabled = await getTrackingEnabled();
                if (!isStopped) trackingEnabled ??= enabled;
            } catch {
                // Keep falling back to getTrackingEnabled() on demand.
            }
        })();

        const onTabRemoved = () => {
            if (!ingestion.hasPendingUsage) return;
            void ingestion.flush().catch((err: unknown) => {
                console.error("Failed to flush usage on tab close:", err);
            });
        };

        const stopWebRequest = startWebRequestTracking({
            getFrame: deps.getFrame,
            isTrackingEnabled,
            isDownloadRequest: (details) =>
                activeDownloadTracker?.isDownloadRequest(details) ?? false,
            onUsage: (tabUrl, bytes, frameUrl) => {
                ingestion.bufferTabUsage(tabUrl, bytes, frameUrl);
            },
        });
        chrome.tabs.onRemoved.addListener(onTabRemoved);

        const stopAutoFlush = ingestion.startAutoFlush();

        let permissionsEpoch = 0;
        let unwatchDownloadsPermission: (() => void) | undefined;

        if (deps.downloads !== null) {
            const getDownloadsApi = (): DownloadApi | undefined =>
                deps.downloads === undefined ? chrome.downloads : (deps.downloads ?? undefined);

            const syncDownloads = (granted: boolean) => {
                if (isStopped) return;
                if (granted) {
                    if (activeDownloadTracker) return;
                    const api = getDownloadsApi();
                    if (!api) return;
                    activeDownloadTracker = createDownloadTracker({
                        downloads: api,
                        isTrackingEnabled,
                        getCheckpoints: deps.getDownloadCheckpoints,
                        commitProgress: deps.commitDownloadProgress,
                        refreshBadge,
                    });
                    return;
                }
                activeDownloadTracker?.dispose();
                activeDownloadTracker = undefined;
                void clearDownloadCheckpoints().catch((err: unknown) => {
                    console.error("Failed to clear download checkpoints:", err);
                });
            };

            // Attach listeners synchronously so MV3 wakeups don't miss download events.
            if (getDownloadsApi()) {
                syncDownloads(true);
            }
            unwatchDownloadsPermission = watchOptionalPermission(
                "downloads",
                (granted) => {
                    permissionsEpoch += 1;
                    syncDownloads(granted);
                },
                deps.permissions,
            );
            const startupEpoch = permissionsEpoch;
            downloadsReadyPromise = (async () => {
                let granted = false;
                try {
                    granted = await hasOptionalPermission("downloads", deps.permissions);
                } catch (err) {
                    console.error('Failed to check optional "downloads" permission:', err);
                }
                if (isStopped || permissionsEpoch !== startupEpoch) return;
                syncDownloads(granted);
            })();
        }

        stopTracking = () => {
            isStopped = true;
            trackingEnabled = undefined;
            stopTracking = undefined;
            stopWebRequest();
            chrome.tabs.onRemoved.removeListener(onTabRemoved);
            stopAutoFlush();
            unwatchDownloadsPermission?.();
            unwatchDownloadsPermission = undefined;
            downloadsReadyPromise = undefined;
            activeDownloadTracker?.dispose();
            activeDownloadTracker = undefined;
            stopTrackingWatch();
        };

        return stopTracking;
    }

    return {
        get hasPendingUsage() {
            return ingestion.hasPendingUsage;
        },
        start,
        recordSenderUsage(sender, bytes) {
            return ingestion.recordSenderUsage(sender, bytes);
        },
        flush() {
            return ingestion.flush();
        },
        async whenDownloadsIdle() {
            await downloadsReadyPromise;
            await activeDownloadTracker?.whenIdle();
        },
    };
}
