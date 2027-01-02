import { DEV_TOOLS_ENABLED } from "@shared/extension/devTools";
import { defineBackground } from "wxt/utils/define-background";

import { attachDevTools } from "./devTools";
import { cancelEstimate, estimateMedia } from "./estimateMedia";
import { estimatePlaylist, getPlaylistProgress } from "./estimatePlaylist";
import { setupBackgroundLifecycle } from "./lifecycle";
import { createPageVideoDiscovery } from "./pageVideos";
import { attachRpcRouter } from "./rpcRouter";
import { backfillVideoMetadata, createUsageTracker } from "./usage";

export default defineBackground(() => {
    const usageTracker = createUsageTracker();
    const pageVideoDiscovery = createPageVideoDiscovery();

    attachRpcRouter({
        estimateMedia,
        cancelEstimate,
        estimatePlaylist,
        getPlaylistProgress,
        addUsage: (sender, traffic) => usageTracker.recordSenderUsage(sender, traffic),
        addPageDownload: (sender, download) => usageTracker.recordPageDownload(sender, download),
        addCancelledDownload: (sender, download) =>
            usageTracker.recordCancelledDownload(sender, download),
        clearUsage: () => usageTracker.clearUsage(),
        deleteUsage: (deletion) => usageTracker.deleteUsage(deletion),
        importUsage: (jsonText) => usageTracker.importUsage(jsonText),
        scanTabVideos: (tabId) => pageVideoDiscovery.scanTab(tabId),
        backfillVideoMetadata: (videoKeys) => backfillVideoMetadata(videoKeys),
    });

    if (DEV_TOOLS_ENABLED) attachDevTools(usageTracker);

    usageTracker.start();
    pageVideoDiscovery.start();

    setupBackgroundLifecycle();
});
