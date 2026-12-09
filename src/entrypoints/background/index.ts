import { defineBackground } from "wxt/utils/define-background";

import { estimateMedia } from "./estimateMedia";
import { estimatePlaylist } from "./estimatePlaylist";
import { setupBackgroundLifecycle } from "./lifecycle";
import { createPageVideoDiscovery } from "./pageVideos";
import { attachRpcRouter } from "./rpcRouter";
import { backfillWatchHistoryMetadata, createUsageTracker } from "./usage";

export default defineBackground(() => {
    const usageTracker = createUsageTracker();
    const pageVideoDiscovery = createPageVideoDiscovery();

    attachRpcRouter({
        estimateMedia,
        estimatePlaylist,
        addUsage: (sender, bytes) => usageTracker.recordSenderUsage(sender, bytes),
        scanTabVideos: (tabId) => pageVideoDiscovery.scanTab(tabId),
        backfillVideoMetadata: async (videoKeys) => {
            const { attempted, updated } = await backfillWatchHistoryMetadata({ videoKeys });
            return { attempted, updated };
        },
    });

    usageTracker.start();
    pageVideoDiscovery.start();

    setupBackgroundLifecycle();
});
