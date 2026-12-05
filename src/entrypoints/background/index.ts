import { defineBackground } from "wxt/utils/define-background";

import { setupBadgeRollover } from "./badgeRollover";
import { setupInstallCleanup } from "./installCleanup";
import { attachMessageHandler } from "./messageHandler";
import { createPageVideoDetector } from "./pageVideos";
import { createUsageTracker } from "./usage";

export default defineBackground(() => {
    const usageTracker = createUsageTracker();
    const pageVideoDetector = createPageVideoDetector();

    attachMessageHandler(usageTracker, pageVideoDetector);

    usageTracker.start();
    pageVideoDetector.start();

    setupInstallCleanup();

    setupBadgeRollover();
});
