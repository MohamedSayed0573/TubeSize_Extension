import type { PageDownload, Traffic, UsageDeletion } from "@app-types/types";
import type { ParsedPlatformMedia } from "@shared/domain/platformUrl";
import { getTrackingEnabled, watchTrackingEnabled } from "@shared/domain/trackingPolicy";
import { isFirefox } from "@shared/extension/browser";
import type { OptionalPermissionsApi } from "@shared/extension/optionalPermissions";
import { ImportSchema } from "@shared/utils/schema";

import { refreshUsageBadge } from "@/badge";
import type { commitDownloadProgress, commitUsageBatch } from "@/db";

import {
    type CancelledDownloadTracker,
    startCancelledDownloadTracking,
} from "./cancelledDownloads";
import { type DownloadTrackingHandle, startDownloadTracking } from "./downloadPermissionGate";
import type { DownloadApi } from "./downloadTracker";
import { createUsageIngestion } from "./ingestion";
import { type PageDownloadTracker, startPageDownloadTracking } from "./pageDownloads";
import { startUploadTracking } from "./uploads";
import { trackHistoryRemoval } from "./videoMetadata";
import { type GetFrameFn, startWebRequestTracking } from "./webRequest";

export { isExtensionUrl } from "./ingestion";
export { backfillVideoMetadata } from "./videoMetadata";

export interface UsageTrackerDeps {
    recordMetadata?: (media: ParsedPlatformMedia, url: string) => Promise<void>;
    getFrame?: GetFrameFn;
    downloads?: DownloadApi | null;
    permissions?: OptionalPermissionsApi;
    commitUsageBatch?: typeof commitUsageBatch;
    commitDownloadProgress?: typeof commitDownloadProgress;
}

export interface UsageTracker {
    readonly hasPendingUsage: boolean;
    start(): () => void;
    recordSenderUsage(sender: chrome.runtime.MessageSender, traffic: Traffic): Promise<null>;
    /** Counts the sender's own HTML file, unless its `Content-Length` was counted already. */
    recordPageDownload(sender: chrome.runtime.MessageSender, download: PageDownload): Promise<null>;
    /** Counts what the sender had read of a download that it stopped. */
    recordCancelledDownload(
        sender: chrome.runtime.MessageSender,
        download: PageDownload,
    ): Promise<null>;
    flush(): Promise<void>;
    clearUsage(): Promise<null>;
    deleteUsage(deletion: UsageDeletion): Promise<null>;
    importUsage(jsonText: string): Promise<null>;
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
    let pageDownloads: PageDownloadTracker | undefined;
    let cancelledDownloads: CancelledDownloadTracker | undefined;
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

        const onUsage = (tabUrl: string, bytes: number, frameUrl?: string) => {
            ingestion.bufferTabUsage(tabUrl, { downloaded: bytes, uploaded: 0 }, frameUrl);
        };
        const onUpload = (tabUrl: string, bytes: number, frameUrl?: string) => {
            ingestion.bufferTabUsage(tabUrl, { downloaded: 0, uploaded: bytes }, frameUrl);
        };
        const stopWebRequest = startWebRequestTracking({
            getFrame: deps.getFrame,
            isTrackingEnabled,
            isDownloadRequest: (details) => downloadsHandle?.isDownloadRequest(details) ?? false,
            onUsage,
        });
        pageDownloads = startPageDownloadTracking();
        cancelledDownloads = startCancelledDownloadTracking();
        const stopUploads = isFirefox()
            ? startUploadTracking({ isTrackingEnabled, onUpload })
            : undefined;
        chrome.tabs.onRemoved.addListener(onTabRemoved);

        const stopAutoFlush = ingestion.startAutoFlush();

        stopTracking = () => {
            isStopped = true;
            trackingEnabled = undefined;
            stopTracking = undefined;
            stopWebRequest();
            pageDownloads?.stop();
            pageDownloads = undefined;
            cancelledDownloads?.stop();
            cancelledDownloads = undefined;
            stopUploads?.();
            chrome.tabs.onRemoved.removeListener(onTabRemoved);
            stopAutoFlush();
            downloadsHandle?.stop();
            downloadsHandle = undefined;
            stopTrackingWatch();
        };

        return stopTracking;
    }

    async function replaceUsage(replace: () => Promise<void>): Promise<void> {
        await (downloadsHandle ? downloadsHandle.replaceUsage(replace) : replace());
    }

    return {
        get hasPendingUsage() {
            return ingestion.hasPendingUsage;
        },
        start,
        recordSenderUsage(sender, traffic) {
            return ingestion.recordSenderUsage(sender, traffic);
        },
        async recordPageDownload(sender, { url, bytes }) {
            const response = await pageDownloads?.takeResponse(sender, url);
            if (!response?.isUnmeasured) return null;
            // While Chrome preloads a page, its tab still has the address of the page on screen.
            const pageSender = response.isTopLevel ? { ...sender, tab: undefined } : sender;
            return await ingestion.recordSenderUsage(pageSender, {
                downloaded: bytes,
                uploaded: 0,
            });
        },
        async recordCancelledDownload(sender, { url, bytes }) {
            if (!(await cancelledDownloads?.didFail(sender, url))) return null;
            return await ingestion.recordSenderUsage(sender, { downloaded: bytes, uploaded: 0 });
        },
        flush() {
            return ingestion.flush();
        },
        clearUsage() {
            return changeStoredUsage(() =>
                trackHistoryRemoval(() => replaceUsage(() => ingestion.clearUsage())),
            );
        },
        deleteUsage(deletion) {
            const remove = async () => {
                if (deletion.type !== "video") await downloadsHandle?.saveProgress();
                await ingestion.deleteUsage(deletion);
            };
            return changeStoredUsage(
                deletion.type === "site" ? remove : () => trackHistoryRemoval(remove),
            );
        },
        async importUsage(jsonText) {
            const parsed: unknown = JSON.parse(jsonText);
            const result = ImportSchema.safeParse(parsed);
            if (!result.success) {
                throw new Error(result.error.message);
            }
            return await changeStoredUsage(() =>
                replaceUsage(() => ingestion.replaceSiteUsage(result.data)),
            );
        },
        async whenDownloadsIdle() {
            await downloadsHandle?.whenIdle();
        },
    };
}
