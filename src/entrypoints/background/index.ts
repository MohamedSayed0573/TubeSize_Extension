import { defineBackground } from "wxt/utils/define-background";

import { setupBadgeRollover } from "./badgeRollover";
import { createPlaylistEstimator } from "./estimatePlaylist";
import { setupInstallCleanup } from "./installCleanup";
import { attachMessageHandler } from "./messageHandler";
import { createPageVideoDiscovery } from "./pageVideos";
import { createUsageTracker } from "./usage";

export default defineBackground(() => {
    const usageTracker = createUsageTracker();
    const pageVideoDiscovery = createPageVideoDiscovery();
    const playlistEstimator = createPlaylistEstimator();

    attachMessageHandler(usageTracker, pageVideoDiscovery, playlistEstimator);

    usageTracker.start();
    pageVideoDiscovery.start();

    setupInstallCleanup();

    setupBadgeRollover();
});
