import { defineBackground } from "wxt/utils/define-background";

import { setupBadgeRollover } from "./badgeRollover";
import { setupInstallCleanup } from "./installCleanup";
import { createPageVideoDiscovery } from "./pageVideos";
import { attachRpcRouter } from "./rpcRouter";
import { createUsageTracker } from "./usage";

export default defineBackground(() => {
    const usageTracker = createUsageTracker();
    const pageVideoDiscovery = createPageVideoDiscovery();

    attachRpcRouter({
        recordSenderUsage: (sender, bytes) => usageTracker.recordSenderUsage(sender, bytes),
        scanTab: (tabId) => pageVideoDiscovery.scanTab(tabId),
    });

    usageTracker.start();
    pageVideoDiscovery.start();

    setupInstallCleanup();

    setupBadgeRollover();
});
