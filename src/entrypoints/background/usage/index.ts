import type { Origin, VideoKey } from "@app-types/types";
import { isFirefox } from "@lib/browser";
import {
    type OptionalPermissionsApi,
    type PermissionGate,
    gateByOptionalPermission,
} from "@lib/optionalPermissions";
import type { ParsedPlatformMedia } from "@lib/platformUrl";

import { refreshUsageBadge } from "@/badge";
import {
    type DownloadCheckpoint,
    type DownloadCommitBatch,
    MAX_SAFE_BYTES,
    clearDownloadCheckpoints,
} from "@/db";

import {
    DOWNLOAD_DEDUP_FINISHED_TTL_MS,
    DOWNLOAD_POLL_INTERVAL_MS,
    type DownloadApi,
    type DownloadTracker,
    createDownloadTracker,
    isAttachmentNavigation,
} from "./downloadTracker";
import { USAGE_FLUSH_INTERVAL_MS, createUsageIngestion, isExtensionUrl } from "./ingestion";
import { type BackgroundTrackingPolicy, createBackgroundTrackingPolicy } from "./trackingPolicy";

export {
    DOWNLOAD_DEDUP_FINISHED_TTL_MS,
    DOWNLOAD_POLL_INTERVAL_MS,
    USAGE_FLUSH_INTERVAL_MS,
    isExtensionUrl,
};
export type { DownloadApi };

const CONTENT_LENGTH_HEADER = "content-length";
const NO_TAB_ID = -1;

// Chrome reports `initiator` (already an origin); Firefox has no `initiator`
// and reports `originUrl`/`documentUrl` (full URLs) instead.
export type CompletedRequestDetails = chrome.webRequest.OnCompletedDetails & {
    originUrl?: string;
    documentUrl?: string;
};

type GetFrameFn = (
    details: chrome.webNavigation.GetFrameDetails,
) => Promise<chrome.webNavigation.GetFrameResultDetails | null>;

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
    trackingPolicy?: Pick<BackgroundTrackingPolicy, "ensureLoaded" | "evaluate">;
}

export interface UsageTracker {
    readonly hasPendingUsage: boolean;
    start(): () => void;
    recordTabUsage(tabUrl: string, bytes: number, frameUrl?: string): Promise<boolean>;
    flush(): Promise<void>;
    whenDownloadsIdle(): Promise<void>;
}

function isCountableRequest(details: CompletedRequestDetails): boolean {
    return !(
        details.tabId === NO_TAB_ID ||
        isExtensionUrl(details.url) ||
        isExtensionUrl(details.initiator) ||
        isExtensionUrl(details.originUrl) ||
        isExtensionUrl(details.documentUrl) ||
        details.fromCache ||
        details.method === "HEAD" ||
        isAttachmentNavigation(details)
    );
}

function toWireBytes(value: string | undefined): number | undefined {
    if (!value) return undefined;

    const bytes = Number(value);
    return Number.isFinite(bytes) && bytes > 0 && bytes <= MAX_SAFE_BYTES ? bytes : undefined;
}

function getContentLength(details: chrome.webRequest.OnCompletedDetails): number | undefined {
    const header = details.responseHeaders?.find(
        (candidate) => candidate.name.toLowerCase() === CONTENT_LENGTH_HEADER,
    );
    return toWireBytes(header?.value);
}

async function resolveRequestTabUrl(details: CompletedRequestDetails): Promise<string | undefined> {
    if (details.type === "main_frame") {
        return isExtensionUrl(details.url) ? undefined : details.url;
    }

    let tab: chrome.tabs.Tab | undefined;
    try {
        tab = await chrome.tabs.get(details.tabId);
    } catch {
        return undefined;
    }

    const tabUrl = tab?.url;
    if (!tabUrl || isExtensionUrl(tabUrl)) return undefined;
    return tabUrl;
}

export function createUsageTracker(deps: UsageTrackerDeps = {}): UsageTracker {
    let ownedPolicy: BackgroundTrackingPolicy | undefined;
    const activePolicy = () => deps.trackingPolicy ?? ownedPolicy;
    const trackingPolicy: Pick<BackgroundTrackingPolicy, "ensureLoaded" | "evaluate"> = {
        ensureLoaded: async () =>
            activePolicy()?.ensureLoaded() ?? { trackingEnabled: true, excludedSites: [] },
        evaluate: (urlOrOrigin) => activePolicy()?.evaluate(urlOrOrigin) ?? { status: "track" },
    };
    const refreshBadge = deps.refreshBadge ?? refreshUsageBadge;

    const ingestion = createUsageIngestion({
        writeSiteUsage: deps.writeSiteUsage,
        writeWatchHistory: deps.writeWatchHistory,
        refreshBadge,
        recordMetadata: deps.recordMetadata,
        commitDownloadProgress: deps.commitDownloadProgress,
        trackingPolicy,
    });

    let activeDownloadTracker: DownloadTracker | undefined;
    let permissionGate: PermissionGate | undefined;
    let stopTracking: (() => void) | undefined;

    async function resolveRequestFrameUrl(
        details: CompletedRequestDetails,
    ): Promise<string | undefined> {
        if (details.frameId <= 0) return undefined;
        if (details.type === "sub_frame") return details.url;
        if (details.documentUrl) return details.documentUrl;
        if (deps.getFrame === null) return undefined;

        const getFrame: GetFrameFn | undefined =
            deps.getFrame ??
            (chrome.webNavigation?.getFrame
                ? (query) => chrome.webNavigation.getFrame(query)
                : undefined);
        if (!getFrame) return undefined;

        try {
            const frame = await getFrame(
                details.documentId
                    ? { documentId: details.documentId }
                    : { tabId: details.tabId, frameId: details.frameId },
            );
            return frame?.url || undefined;
        } catch {
            return undefined;
        }
    }

    async function trackRequest(details: CompletedRequestDetails) {
        try {
            if (!isCountableRequest(details)) return;
            const bytes = getContentLength(details);
            if (bytes === undefined) return;

            const policy = await trackingPolicy.ensureLoaded();
            if (!policy.trackingEnabled) return;

            const [tabUrl, frameUrl] = await Promise.all([
                resolveRequestTabUrl(details),
                resolveRequestFrameUrl(details),
            ]);
            if (!tabUrl) return;

            if (trackingPolicy.evaluate(tabUrl).status !== "track") return;

            if (activeDownloadTracker?.isDownloadRequest(details)) return;

            ingestion.bufferTabUsage(tabUrl, bytes, frameUrl);
        } catch (err) {
            console.error("Failed to track request usage:", err);
        }
    }

    const onRequestCompleted = (details: CompletedRequestDetails) => {
        void trackRequest(details);
    };

    function start(): () => void {
        if (stopTracking) return stopTracking;

        if (!deps.trackingPolicy) {
            ownedPolicy = createBackgroundTrackingPolicy({
                onTrackingEnabledChange: async (enabled) => {
                    if (!enabled && ingestion.hasPendingUsage) {
                        await ingestion.flush().catch((err) => {
                            console.error("Failed to flush usage before pause:", err);
                        });
                    }
                    await refreshBadge().catch((err) => {
                        console.error("Failed to refresh usage badge:", err);
                    });
                },
            });
        }

        const onTabRemoved = () => {
            if (!ingestion.hasPendingUsage) return;
            void ingestion.flush().catch((err: unknown) => {
                console.error("Failed to flush usage on tab close:", err);
            });
        };

        // `extraHeaders` is Chromium-only; Firefox rejects it.
        chrome.webRequest.onCompleted.addListener(
            onRequestCompleted,
            { urls: ["<all_urls>"] },
            isFirefox() ? ["responseHeaders"] : ["responseHeaders", "extraHeaders"],
        );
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
                            trackingPolicy,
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
            chrome.webRequest.onCompleted.removeListener(onRequestCompleted);
            chrome.tabs.onRemoved.removeListener(onTabRemoved);
            stopAutoFlush();
            permissionGate?.dispose();
            permissionGate = undefined;
            activeDownloadTracker = undefined;
            ownedPolicy?.dispose();
            ownedPolicy = undefined;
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
