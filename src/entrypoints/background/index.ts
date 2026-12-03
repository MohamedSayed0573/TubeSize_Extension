import { gateByOptionalPermission } from "@lib/optionalPermissions";
import { defineBackground } from "wxt/utils/define-background";

import { clearDownloadCheckpoints } from "@/db";

import { setupBadgeRollover } from "./badgeRollover";
import { createDownloadDedup } from "./downloadDedup";
import { createDownloadTracker } from "./downloadTracker";
import { createPlaylistEstimator } from "./estimatePlaylist";
import { setupInstallCleanup } from "./installCleanup";
import { attachMessageHandler } from "./messageHandler";
import { createTabMediaRegistry } from "./tabMediaRegistry";
import { createUsageIngestion } from "./usageIngestion";
import { setupTrackUsage } from "./usageTracker";

export default defineBackground(() => {
    const usageIngestion = createUsageIngestion();
    const tabMediaRegistry = createTabMediaRegistry();
    const playlistEstimator = createPlaylistEstimator();
    const downloadDedup = createDownloadDedup((tabUrl, bytes) => {
        usageIngestion.bufferTabUsage(tabUrl, bytes);
    });

    attachMessageHandler(usageIngestion, tabMediaRegistry, playlistEstimator);

    setupTrackUsage(usageIngestion, downloadDedup, tabMediaRegistry);
    gateByOptionalPermission("downloads", {
        initialGranted: Boolean(chrome.downloads),
        mount: () => {
            if (!chrome.downloads) {
                downloadDedup.setActive(false);
                return undefined;
            }
            downloadDedup.setActive(true);
            const tracker = createDownloadTracker(downloadDedup);
            return () => {
                tracker.dispose();
                downloadDedup.setActive(false);
            };
        },
        onPermissionAbsent: () => {
            downloadDedup.setActive(false);
            void clearDownloadCheckpoints().catch((err) => {
                console.error("Failed to clear download checkpoints:", err);
            });
        },
    });

    setupInstallCleanup();

    setupBadgeRollover();
});
