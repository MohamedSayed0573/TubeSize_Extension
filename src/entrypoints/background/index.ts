import { defineBackground } from "wxt/utils/define-background";

import { setupBadgeRollover } from "./badgeRollover";
import { createDownloadDedup } from "./downloadDedup";
import { createOptionalDownloadTracker } from "./downloadTracker";
import { setupInstallCleanup } from "./installCleanup";
import { attachMessageHandler } from "./messageHandler";
import { createTabMediaRegistry } from "./tabMediaRegistry";
import { createUsageIngestion } from "./usageIngestion";
import { setupTrackUsage } from "./usageTracker";

export default defineBackground(() => {
    const usageIngestion = createUsageIngestion();
    const tabMediaRegistry = createTabMediaRegistry();
    const downloadDedup = createDownloadDedup(
        (tabUrl, bytes) => {
            usageIngestion.bufferTabUsage(tabUrl, bytes);
        },
        { initialActive: false },
    );

    attachMessageHandler(usageIngestion, tabMediaRegistry);

    setupTrackUsage(usageIngestion, downloadDedup, tabMediaRegistry);
    createOptionalDownloadTracker(downloadDedup);

    setupInstallCleanup();

    setupBadgeRollover();
});
