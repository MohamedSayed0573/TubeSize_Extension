import { afterEach, spyOn } from "bun:test";

import { fakeBrowser } from "@webext-core/fake-browser";

import { clearDatabaseData } from "@/db";
import { attachMessageHandler } from "@/entrypoints/background/messageHandler";
import type { UsageTracker } from "@/entrypoints/background/usage";

export function setupMessageHandlerHarness() {
    const cleanups: Array<() => void> = [];
    let attached = false;
    let detachRootHandlers: (() => void) | undefined;
    let rootListener: Parameters<typeof fakeBrowser.runtime.onMessage.addListener>[0] | undefined;
    let senderTabUrl: string | undefined;
    let senderFrameUrl: string | undefined;

    function attachWrappedRootListener() {
        if (!rootListener) return;
        const listener = rootListener;
        fakeBrowser.runtime.onMessage.addListener((message, sender, sendResponse) =>
            listener(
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

    function ensureMessageHandlersAttached(usageTracker?: Pick<UsageTracker, "recordTabUsage">) {
        if (usageTracker) {
            detachRootHandlers?.();
            detachRootHandlers = undefined;
            attached = false;
        }
        if (!attached) {
            const addListenerSpy = spyOn(fakeBrowser.runtime.onMessage, "addListener");
            detachRootHandlers = attachMessageHandler(usageTracker);
            rootListener = addListenerSpy.mock.calls[0]?.[0];
            addListenerSpy.mockRestore();
            if (rootListener) {
                fakeBrowser.runtime.onMessage.removeListener(rootListener);
                attachWrappedRootListener();
            }
            attached = true;
        } else {
            attachWrappedRootListener();
        }
    }

    afterEach(async () => {
        senderTabUrl = undefined;
        senderFrameUrl = undefined;
        while (cleanups.length > 0) cleanups.pop()?.();
        await clearDatabaseData();
    });

    return {
        cleanups,
        ensureMessageHandlersAttached,
        resetMessageHandlers: () => {
            detachRootHandlers?.();
            detachRootHandlers = undefined;
            attached = false;
        },
        setSenderTabUrl: (url: string | undefined) => {
            senderTabUrl = url;
        },
        setSenderFrameUrl: (url: string | undefined) => {
            senderFrameUrl = url;
        },
    };
}
