import { afterEach, beforeEach, spyOn } from "bun:test";

import { fakeBrowser } from "@webext-core/fake-browser";

import { clearDatabaseData } from "@/db";
import { estimateMedia } from "@/entrypoints/background/estimateMedia";
import { estimatePlaylist } from "@/entrypoints/background/estimatePlaylist";
import { createPageVideoDiscovery } from "@/entrypoints/background/pageVideos";
import { attachRpcRouter } from "@/entrypoints/background/rpcRouter";
import { createUsageTracker } from "@/entrypoints/background/usage";

export function setupRpcRouterHarness() {
    const cleanups: Array<() => void> = [];
    let detachRpcRouter: (() => void) | undefined;
    let senderTabUrl: string | undefined;
    let senderFrameUrl: string | undefined;

    function ensureRpcRouterAttached() {
        if (detachRpcRouter) return;
        const addListenerSpy = spyOn(fakeBrowser.runtime.onMessage, "addListener");
        const usageTracker = createUsageTracker();
        const pageVideoDiscovery = createPageVideoDiscovery();
        detachRpcRouter = attachRpcRouter({
            estimateMedia,
            estimatePlaylist,
            addUsage: (sender, bytes) => usageTracker.recordSenderUsage(sender, bytes),
            scanTabVideos: (tabId) => pageVideoDiscovery.scanTab(tabId),
        });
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
        detachRpcRouter?.();
        detachRpcRouter = undefined;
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
