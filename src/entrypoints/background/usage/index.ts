import type { Origin, VideoKey } from "@app-types/types";
import {
    type OptionalPermissionsApi,
    type PermissionGate,
    gateByOptionalPermission,
} from "@lib/optionalPermissions";
import type { ParsedPlatformMedia } from "@lib/platformUrl";
import { watchTrackingEnabled } from "@lib/trackingPolicy";

import { refreshUsageBadge } from "@/badge";
import { type DownloadCheckpoint, type DownloadCommitBatch, clearDownloadCheckpoints } from "@/db";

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
    writeSiteUsage?: (siteUsage: Record<Origin, number>) => Promise<void>;
    writeWatchHistory?: (watchHistory: Record<VideoKey, number>) => Promise<void>;
    refreshBadge?: () => Promise<void>;
    recordMetadata?: (media: ParsedPlatformMedia, url: string) => Promise<void>;
    getFrame?: GetFrameFn | null;
    downloads?: DownloadApi | null;
    permissions?: OptionalPermissionsApi;
    loadCheckpoints?: () => Promise<DownloadCheckpoint[]>;
    commitDownloadProgress?: (batch: DownloadCommitBatch) => Promise<void>;
    clearDownloadCheckpoints?: () => Promise<void>;
}

export interface UsageTracker {
    readonly hasPendingUsage: boolean;
    start(): () => void;
    recordTabUsage(tabUrl: string, bytes: number, frameUrl?: string): Promise<boolean>;
    flush(): Promise<void>;
    whenDownloadsIdle(): Promise<void>;
}

export function createUsageTracker(deps: UsageTrackerDeps = {}): UsageTracker {
    const refreshBadge = deps.refreshBadge ?? refreshUsageBadge;
    const ingestion = createUsageIngestion({
        writeSiteUsage: deps.writeSiteUsage,
        writeWatchHistory: deps.writeWatchHistory,
        refreshBadge,
        recordMetadata: deps.recordMetadata,
        commitDownloadProgress: deps.commitDownloadProgress,
    });

    let activeDownloadTracker: DownloadTracker | undefined;
    let permissionGate: PermissionGate | undefined;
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
                await refreshBadge().catch((err) => {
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

        if (deps.downloads !== null) {
            const getDownloadsApi = (): DownloadApi | undefined =>
                deps.downloads === undefined ? chrome.downloads : (deps.downloads ?? undefined);
            const clearCheckpoints = deps.clearDownloadCheckpoints ?? clearDownloadCheckpoints;

            permissionGate = gateByOptionalPermission(
                "downloads",
                {
                    initialGranted: Boolean(getDownloadsApi()),
                    mount: () => {
                        const api = getDownloadsApi();
                        if (!api) return undefined;
                        const tracker = createDownloadTracker({
                            downloads: api,
                            loadCheckpoints: deps.loadCheckpoints,
                            commitBatch: (batch, shouldRefreshBadge) =>
                                ingestion.commitDownloadBatch(batch, shouldRefreshBadge),
                        });
                        activeDownloadTracker = tracker;
                        return () => {
                            tracker.dispose();
                            if (activeDownloadTracker === tracker) {
                                activeDownloadTracker = undefined;
                            }
                        };
                    },
                    onPermissionAbsent: () => {
                        void clearCheckpoints().catch((err: unknown) => {
                            console.error("Failed to clear download checkpoints:", err);
                        });
                    },
                },
                deps.permissions,
            );
        }

        stopTracking = () => {
            stopTracking = undefined;
            stopWebRequest();
            chrome.tabs.onRemoved.removeListener(onTabRemoved);
            stopAutoFlush();
            permissionGate?.dispose();
            permissionGate = undefined;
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
        flush() {
            return ingestion.flush();
        },
        async whenDownloadsIdle() {
            await permissionGate?.whenReady();
            await activeDownloadTracker?.whenIdle();
        },
    };
}
