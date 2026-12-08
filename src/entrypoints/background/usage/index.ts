import {
    type OptionalPermissionsApi,
    hasOptionalPermission,
    watchOptionalPermission,
} from "@lib/optionalPermissions";
import type { ParsedPlatformMedia } from "@lib/platformUrl";
import { watchTrackingEnabled } from "@lib/trackingPolicy";

import { refreshUsageBadge } from "@/badge";
import { clearDownloadCheckpoints } from "@/db";

import {
    DOWNLOAD_DEDUP_FINISHED_TTL_MS,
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
}

export interface UsageTracker {
    readonly hasPendingUsage: boolean;
    start(): () => void;
    recordTabUsage(tabUrl: string, bytes: number, frameUrl?: string): Promise<boolean>;
    recordSenderUsage(sender: chrome.runtime.MessageSender, bytes: unknown): Promise<null>;
    flush(): Promise<void>;
    whenDownloadsIdle(): Promise<void>;
}

export function createUsageTracker(deps: UsageTrackerDeps = {}): UsageTracker {
    const ingestion = createUsageIngestion({
        recordMetadata: deps.recordMetadata,
    });

    let activeDownloadTracker: DownloadTracker | undefined;
    let downloadsReadyPromise: Promise<void> | undefined;
    let stopTracking: (() => void) | undefined;

    function start(): () => void {
        if (stopTracking) return stopTracking;

        const stopTrackingWatch = watchTrackingEnabled((enabled) => {
            void (async () => {
                if (!enabled && ingestion.hasPendingUsage) {
                    await ingestion.flush().catch((err) => {
                        console.error("Failed to flush usage before pause:", err);
                    });
                }
                await refreshUsageBadge().catch((err) => {
                    console.error("Failed to refresh usage badge:", err);
                });
            })();
        });

        const onTabRemoved = () => {
            if (!ingestion.hasPendingUsage) return;
            void ingestion.flush().catch((err: unknown) => {
                console.error("Failed to flush usage on tab close:", err);
            });
        };

        const stopWebRequest = startWebRequestTracking({
            getFrame: deps.getFrame,
            isDownloadRequest: (details) =>
                activeDownloadTracker?.isDownloadRequest(details) ?? false,
            onUsage: (tabUrl, bytes, frameUrl) => {
                ingestion.bufferTabUsage(tabUrl, bytes, frameUrl);
            },
        });
        chrome.tabs.onRemoved.addListener(onTabRemoved);

        const stopAutoFlush = ingestion.startAutoFlush();

        let isStopped = false;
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
                    activeDownloadTracker = createDownloadTracker({ downloads: api });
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
                syncDownloads,
                deps.permissions,
            );
            downloadsReadyPromise = (async () => {
                let granted = false;
                try {
                    granted = await hasOptionalPermission("downloads", deps.permissions);
                } catch (err) {
                    console.error('Failed to check optional "downloads" permission:', err);
                }
                syncDownloads(granted);
            })();
        }

        stopTracking = () => {
            isStopped = true;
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
        recordTabUsage(tabUrl, bytes, frameUrl) {
            return ingestion.recordTabUsage(tabUrl, bytes, frameUrl);
        },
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
