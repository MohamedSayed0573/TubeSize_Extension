import { defineBackground } from "wxt/utils/define-background";

import { estimateMedia } from "./estimateMedia";
import { estimatePlaylist } from "./estimatePlaylist";
import { setupBackgroundLifecycle } from "./lifecycle";
import { createPageVideoDiscovery } from "./pageVideos";
import { attachRpcRouter } from "./rpcRouter";
import { backfillVideoMetadata, createUsageTracker } from "./usage";

export default defineBackground(() => {
    const usageTracker = createUsageTracker();
    const pageVideoDiscovery = createPageVideoDiscovery();

    attachRpcRouter({
        estimateMedia,
        estimatePlaylist,
        addUsage: (sender, bytes) => usageTracker.recordSenderUsage(sender, bytes),
        clearUsage: () => usageTracker.clearUsage(),
        deleteUsage: (deletion) => usageTracker.deleteUsage(deletion),
        importUsage: (jsonText) => usageTracker.importUsage(jsonText),
        scanTabVideos: (tabId) => pageVideoDiscovery.scanTab(tabId),
        backfillVideoMetadata: (videoKeys) => backfillVideoMetadata(videoKeys),
    });

    usageTracker.start();
    pageVideoDiscovery.start();

    setupBackgroundLifecycle();
});
