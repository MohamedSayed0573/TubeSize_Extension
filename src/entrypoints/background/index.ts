import { gateByOptionalPermission } from "@lib/optionalPermissions";
import { defineBackground } from "wxt/utils/define-background";

import { refreshUsageBadge } from "@/badge";
import { clearDownloadCheckpoints } from "@/db";

import { setupBadgeRollover } from "./badgeRollover";
import { createDownloadDedup } from "./downloadDedup";
import { createDownloadTracker } from "./downloadTracker";
import { setupInstallCleanup } from "./installCleanup";
import { attachMessageHandler } from "./messageHandler";
import { createTabMediaRegistry } from "./tabMediaRegistry";
import { createBackgroundTrackingPolicy } from "./trackingPolicy";
import { createUsageIngestion } from "./usageIngestion";
import { setupTrackUsage } from "./usageTracker";

export default defineBackground(() => {
    const trackingPolicy = createBackgroundTrackingPolicy({
        onTrackingEnabledChange: async (enabled) => {
            if (!enabled && usageIngestion.hasPendingUsage) {
                await usageIngestion.flush().catch((err) => {
                    console.error("Failed to flush usage before pause:", err);
                });
            }
            await refreshUsageBadge().catch((err) => {
                console.error("Failed to refresh usage badge:", err);
            });
        },
    });
    const usageIngestion = createUsageIngestion({ trackingPolicy });
    const tabMediaRegistry = createTabMediaRegistry();
    const downloadDedup = createDownloadDedup((tabUrl, bytes) => {
        usageIngestion.bufferTabUsage(tabUrl, bytes);
    });

    attachMessageHandler(usageIngestion, tabMediaRegistry);

    setupTrackUsage(usageIngestion, downloadDedup, tabMediaRegistry, trackingPolicy);
    gateByOptionalPermission("downloads", {
        initialGranted: Boolean(chrome.downloads),
        mount: () => {
            if (!chrome.downloads) {
                downloadDedup.setActive(false);
                return undefined;
            }
            downloadDedup.setActive(true);
            const tracker = createDownloadTracker(downloadDedup, { trackingPolicy });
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
