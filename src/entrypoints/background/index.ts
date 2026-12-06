import { defineBackground } from "wxt/utils/define-background";

import { setupBadgeRollover } from "./badgeRollover";
import { createPlaylistEstimator } from "./estimatePlaylist";
import { setupInstallCleanup } from "./installCleanup";
import { attachMessageHandler } from "./messageHandler";
import { createManifestObserver } from "./pageVideos/manifestObserver";
import { createUsageTracker } from "./usage";

export default defineBackground(() => {
    const usageTracker = createUsageTracker();
    const manifestObserver = createManifestObserver();
    const playlistEstimator = createPlaylistEstimator();

    attachMessageHandler(usageTracker, manifestObserver, playlistEstimator);

    usageTracker.start();
    manifestObserver.start();

    setupInstallCleanup();

    setupBadgeRollover();
});
