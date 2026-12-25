import type { UsageDeletion } from "@app-types/types";
import type { ParsedPlatformMedia } from "@shared/domain/platformUrl";
import { watchRetentionDays } from "@shared/domain/retentionPolicy";
import { getTrackingEnabled, watchTrackingEnabled } from "@shared/domain/trackingPolicy";
import type { OptionalPermissionsApi } from "@shared/extension/optionalPermissions";
import { ImportSchema } from "@shared/utils/schema";

import { refreshUsageBadge } from "@/badge";
import type { commitDownloadProgress, commitUsageBatch } from "@/db";

import { type DownloadTrackingHandle, startDownloadTracking } from "./downloadPermissionGate";
import type { DownloadApi } from "./downloadTracker";
import { createUsageIngestion } from "./ingestion";
import { applyRetentionPolicy } from "./retention";
import { trackHistoryRemoval } from "./videoMetadata";
import { type GetFrameFn, startWebRequestTracking } from "./webRequest";

export { isExtensionUrl } from "./ingestion";
export { backfillVideoMetadata } from "./videoMetadata";

export interface UsageTrackerDeps {
    recordMetadata?: (media: ParsedPlatformMedia, url: string) => Promise<void>;
    getFrame?: GetFrameFn | null;
    downloads?: DownloadApi | null;
    permissions?: OptionalPermissionsApi;
    commitUsageBatch?: typeof commitUsageBatch;
    commitDownloadProgress?: typeof commitDownloadProgress;
}

export interface UsageTracker {
    readonly hasPendingUsage: boolean;
    start(): () => void;
    recordSenderUsage(sender: chrome.runtime.MessageSender, bytes: unknown): Promise<null>;
    flush(): Promise<void>;
    clearUsage(): Promise<null>;
    deleteUsage(deletion: UsageDeletion): Promise<null>;
    importUsage(jsonText: string): Promise<null>;
    applyRetention(): Promise<void>;
    whenDownloadsIdle(): Promise<void>;
}

async function changeStoredUsage(change: () => Promise<void>): Promise<null> {
    await change();
    await refreshUsageBadge().catch((err: unknown) => {
        console.error("Failed to refresh usage badge:", err);
    });
    return null;
}

export function createUsageTracker(deps: UsageTrackerDeps = {}): UsageTracker {
    let trackingEnabled: boolean | undefined;
    const isTrackingEnabled = () => trackingEnabled ?? getTrackingEnabled();

    const ingestion = createUsageIngestion({
        recordMetadata: deps.recordMetadata,
        isTrackingEnabled,
        commitBatch: deps.commitUsageBatch,
    });

    let downloadsHandle: DownloadTrackingHandle | undefined;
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
                await refreshUsageBadge().catch((err) => {
                    console.error("Failed to refresh usage badge:", err);
                });
            })();
        });

        void (async () => {
            const enabled = await getTrackingEnabled().catch(() => undefined);
            if (enabled !== undefined && !isStopped) trackingEnabled ??= enabled;
        })();

        const stopRetentionWatch = watchRetentionDays(() => {
            void applyRetention();
        });

        const onTabRemoved = () => {
            if (!ingestion.hasPendingUsage) return;
            void ingestion.flush().catch((err: unknown) => {
                console.error("Failed to flush usage on tab close:", err);
            });
        };

        downloadsHandle = startDownloadTracking({
            downloads: deps.downloads,
            permissions: deps.permissions,
            isTrackingEnabled,
            commitProgress: deps.commitDownloadProgress,
        });

        const stopWebRequest = startWebRequestTracking({
            getFrame: deps.getFrame,
            isTrackingEnabled,
            isDownloadRequest: (details) => downloadsHandle?.isDownloadRequest(details) ?? false,
            onUsage: (tabUrl, bytes, frameUrl) => {
                ingestion.bufferTabUsage(tabUrl, bytes, frameUrl);
            },
        });
        chrome.tabs.onRemoved.addListener(onTabRemoved);

        const stopAutoFlush = ingestion.startAutoFlush();

        stopTracking = () => {
            isStopped = true;
            trackingEnabled = undefined;
            stopTracking = undefined;
            stopWebRequest();
            chrome.tabs.onRemoved.removeListener(onTabRemoved);
            stopAutoFlush();
            downloadsHandle?.stop();
            downloadsHandle = undefined;
            stopTrackingWatch();
            stopRetentionWatch();
        };

        return stopTracking;
    }

    async function replaceUsage(replace: () => Promise<void>): Promise<void> {
        await (downloadsHandle ? downloadsHandle.replaceUsage(replace) : replace());
    }

    function deleteUsage(deletion: UsageDeletion): Promise<null> {
        // Download bytes only ever count toward today's site usage.
        const canIncludeDownloads = deletion.type === "site" || deletion.type === "dates";
        const remove = async () => {
            if (canIncludeDownloads) await downloadsHandle?.saveProgress();
            await ingestion.deleteUsage(deletion);
        };
        return changeStoredUsage(
            deletion.type === "site" ? remove : () => trackHistoryRemoval(remove),
        );
    }

    function applyRetention(): Promise<void> {
        return applyRetentionPolicy(deleteUsage);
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
        clearUsage() {
            return changeStoredUsage(() =>
                trackHistoryRemoval(() => replaceUsage(() => ingestion.clearUsage())),
            );
        },
        deleteUsage,
        applyRetention,
        async importUsage(jsonText) {
            const parsed: unknown = JSON.parse(jsonText);
            const result = ImportSchema.safeParse(parsed);
            if (!result.success) {
                throw new Error(result.error.message);
            }
            await changeStoredUsage(() =>
                replaceUsage(() => ingestion.replaceSiteUsage(result.data)),
            );
            await applyRetention();
            return null;
        },
        async whenDownloadsIdle() {
            await downloadsHandle?.whenIdle();
        },
    };
}
