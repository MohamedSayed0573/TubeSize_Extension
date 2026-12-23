import {
    type OptionalPermissionsApi,
    hasOptionalPermission,
    watchOptionalPermission,
} from "@shared/extension/optionalPermissions";

import { clearDownloadCheckpoints, type commitDownloadProgress } from "@/db";

import type { DownloadWebRequestCandidate } from "./downloadReconciler";
import { createDownloadTracker, type DownloadApi, type DownloadTracker } from "./downloadTracker";

export interface DownloadTrackingDeps {
    downloads?: DownloadApi | null;
    permissions?: OptionalPermissionsApi;
    isTrackingEnabled?: () => Promise<boolean> | boolean;
    commitProgress?: typeof commitDownloadProgress;
}

export interface DownloadTrackingHandle {
    isDownloadRequest(details: DownloadWebRequestCandidate): boolean;
    whenIdle(): Promise<void>;
    saveProgress(): Promise<void>;
    /**
     * Restarts the tracker around `replace`, which must delete all download checkpoints.
     * A tracker without checkpoints counts only bytes received after it starts.
     */
    replaceUsage(replace: () => Promise<void>): Promise<void>;
    stop(): void;
}

export function startDownloadTracking(deps: DownloadTrackingDeps = {}): DownloadTrackingHandle {
    if (deps.downloads === null) {
        return {
            isDownloadRequest: () => false,
            whenIdle: async () => {},
            saveProgress: async () => {},
            replaceUsage: (replace) => replace(),
            stop: () => {},
        };
    }

    let activeTracker: DownloadTracker | undefined;
    let isStopped = false;

    const createTracker = (): DownloadTracker | undefined => {
        const api = deps.downloads ?? chrome.downloads;
        if (!api) return undefined;
        return createDownloadTracker({
            downloads: api,
            isTrackingEnabled: deps.isTrackingEnabled,
            commitProgress: deps.commitProgress,
        });
    };

    const syncDownloads = (granted: boolean) => {
        if (isStopped) return;
        if (granted) {
            activeTracker ??= createTracker();
            return;
        }
        activeTracker?.dispose();
        activeTracker = undefined;
        void clearDownloadCheckpoints().catch((err: unknown) => {
            console.error("Failed to clear download checkpoints:", err);
        });
    };

    const unwatchPermission = watchOptionalPermission("downloads", syncDownloads, deps.permissions);

    const initialCheck = (async () => {
        let granted = false;
        try {
            granted = await hasOptionalPermission("downloads", deps.permissions);
        } catch (err) {
            console.error('Failed to check optional "downloads" permission:', err);
        }
        if (!isStopped) syncDownloads(granted);
    })();

    return {
        isDownloadRequest: (details) => activeTracker?.isDownloadRequest(details) ?? false,
        async whenIdle() {
            await initialCheck;
            await activeTracker?.whenIdle();
        },
        async saveProgress() {
            await initialCheck;
            await activeTracker?.saveProgress();
        },
        async replaceUsage(replace) {
            await initialCheck;
            const previous = activeTracker;
            previous?.dispose();
            await previous?.whenIdle();
            try {
                await replace();
            } finally {
                // Unless permission was revoked or tracking stopped in the meantime.
                if (previous && activeTracker === previous) activeTracker = createTracker();
            }
        },
        stop() {
            if (isStopped) return;
            isStopped = true;
            unwatchPermission();
            activeTracker?.dispose();
            activeTracker = undefined;
        },
    };
}
