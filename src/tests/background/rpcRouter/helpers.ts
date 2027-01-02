import { afterEach, beforeEach, spyOn } from "bun:test";

import { fakeBrowser } from "@webext-core/fake-browser";

import { clearDatabaseData } from "@/db";
import { cancelEstimate, estimateMedia } from "@/entrypoints/background/estimateMedia";
import { estimatePlaylist, getPlaylistProgress } from "@/entrypoints/background/estimatePlaylist";
import { createPageVideoDiscovery } from "@/entrypoints/background/pageVideos";
import { attachRpcRouter } from "@/entrypoints/background/rpcRouter";
import { backfillVideoMetadata, createUsageTracker } from "@/entrypoints/background/usage";

export function setupRpcRouterHarness() {
    const cleanups: Array<() => void> = [];
    let isAttached = false;
    let senderTabUrl: string | undefined;
    let senderFrameUrl: string | undefined;

    function ensureRpcRouterAttached() {
        if (isAttached) return;
        const addListenerSpy = spyOn(fakeBrowser.runtime.onMessage, "addListener");
        const usageTracker = createUsageTracker();
        const pageVideoDiscovery = createPageVideoDiscovery();
        attachRpcRouter({
            estimateMedia,
            cancelEstimate,
            estimatePlaylist,
            getPlaylistProgress,
            addUsage: (sender, traffic) => usageTracker.recordSenderUsage(sender, traffic),
            addPageDownload: (sender, download) =>
                usageTracker.recordPageDownload(sender, download),
            addCancelledDownload: (sender, download) =>
                usageTracker.recordCancelledDownload(sender, download),
            clearUsage: () => usageTracker.clearUsage(),
            deleteUsage: (deletion) => usageTracker.deleteUsage(deletion),
            importUsage: (jsonText) => usageTracker.importUsage(jsonText),
            scanTabVideos: (tabId) => pageVideoDiscovery.scanTab(tabId),
            backfillVideoMetadata: (videoKeys) => backfillVideoMetadata(videoKeys),
        });
        isAttached = true;
        const rootListener = addListenerSpy.mock.calls[0]?.[0];
        addListenerSpy.mockRestore();
        if (rootListener) {
            fakeBrowser.runtime.onMessage.removeListener(rootListener);
            fakeBrowser.runtime.onMessage.addListener((message, sender, sendResponse) =>
                rootListener(
                    message,
                    {
                        ...sender,
                        ...(senderTabUrl !== undefined && {
                            tab: { url: senderTabUrl } as chrome.tabs.Tab,
                        }),
                        ...(senderFrameUrl !== undefined && { url: senderFrameUrl }),
                    },
                    sendResponse,
                ),
            );
        }
    }

    beforeEach(async () => {
        await clearDatabaseData();
    });

    afterEach(async () => {
        isAttached = false;
        senderTabUrl = undefined;
        senderFrameUrl = undefined;
        while (cleanups.length > 0) cleanups.pop()?.();
        await clearDatabaseData();
    });

    return {
        cleanups,
        ensureRpcRouterAttached,
        setSenderTabUrl: (url: string | undefined) => {
            senderTabUrl = url;
        },
        setSenderFrameUrl: (url: string | undefined) => {
            senderFrameUrl = url;
        },
    };
}
