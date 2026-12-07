import { afterEach, beforeEach, spyOn } from "bun:test";

import { fakeBrowser } from "@webext-core/fake-browser";

import { clearDatabaseData } from "@/db";
import { attachMessageHandler } from "@/entrypoints/background/messageHandler";

export function setupMessageHandlerHarness() {
    const cleanups: Array<() => void> = [];
    let detachMessageHandler: (() => void) | undefined;
    let senderTabUrl: string | undefined;
    let senderFrameUrl: string | undefined;

    function ensureMessageHandlersAttached() {
        if (detachMessageHandler) return;
        const addListenerSpy = spyOn(fakeBrowser.runtime.onMessage, "addListener");
        detachMessageHandler = attachMessageHandler();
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
        detachMessageHandler?.();
        detachMessageHandler = undefined;
        senderTabUrl = undefined;
        senderFrameUrl = undefined;
        while (cleanups.length > 0) cleanups.pop()?.();
        await clearDatabaseData();
    });

    return {
        cleanups,
        ensureMessageHandlersAttached,
        setSenderTabUrl: (url: string | undefined) => {
            senderTabUrl = url;
        },
        setSenderFrameUrl: (url: string | undefined) => {
            senderFrameUrl = url;
        },
    };
}
