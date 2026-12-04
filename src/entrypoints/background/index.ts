import { defineBackground } from "wxt/utils/define-background";

import { setupBadgeRollover } from "./badgeRollover";
import { setupInstallCleanup } from "./installCleanup";
import { createManifestObserver } from "./manifestObserver";
import { attachMessageHandler } from "./messageHandler";
import { createUsageTracker } from "./usage";

export default defineBackground(() => {
    const usageTracker = createUsageTracker();
    const manifestObserver = createManifestObserver();

    attachMessageHandler(usageTracker, manifestObserver);

    usageTracker.start();
    manifestObserver.start();

    setupInstallCleanup();

    setupBadgeRollover();
});
