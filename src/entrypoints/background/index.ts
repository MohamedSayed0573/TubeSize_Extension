import { defineBackground } from "wxt/utils/define-background";

import { setupBadgeRollover } from "./badgeRollover";
import { setupInstallCleanup } from "./installCleanup";
import { attachMessageHandler } from "./messageHandler";
import { createPageVideoDiscovery } from "./pageVideos";
import { createUsageTracker } from "./usage";

export default defineBackground(() => {
    const usageTracker = createUsageTracker();
    const pageVideoDiscovery = createPageVideoDiscovery();

    attachMessageHandler(usageTracker, pageVideoDiscovery);

    usageTracker.start();
    pageVideoDiscovery.start();

    setupInstallCleanup();

    setupBadgeRollover();
});
