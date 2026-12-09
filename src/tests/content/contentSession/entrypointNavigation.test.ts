import { describe, expect, jest, test } from "bun:test";

import type { EstimateMediaMessage } from "@app-types/types";
import { saveMediaCache } from "@shared/extension/mediaCache";
import { saveSettings } from "@shared/extension/settings";
import { fireEvent } from "@testing-library/dom";
import type { ContentScriptContext } from "wxt/utils/content-script-context";

import { isSamePageNavigation } from "@/entrypoints/content/contentSession";
import { HOVER_DELAY_MS } from "@/entrypoints/content/hoverPreview";
import contentScript from "@/entrypoints/content/index";
import { onBackgroundMessage } from "@/messaging";

import { waitFor } from "../../waitFor";
import {
    createVideo,
    getHoverHost,
    getToastHost,
    HIGH_BITRATE_VOD,
    SAMPLE_TWITCH_LIVE,
    setupContentSessionHarness,
} from "./helpers";

const { messageCleanups } = setupContentSessionHarness();

function dispatchLocationChange(oldHref: string, newHref: string) {
    const event = Object.assign(new Event("wxt:locationchange"), {
        oldUrl: new URL(oldHref),
        newUrl: new URL(newHref),
    });
    window.dispatchEvent(event);
}

function createFakeContentScriptContext() {
    const controller = new AbortController();
    const invalidatedCallbacks: Array<() => void> = [];

    const ctx = {
        get signal() {
            return controller.signal;
        },
        get isInvalid() {
            return controller.signal.aborted;
        },
        onInvalidated(cb: () => void) {
            invalidatedCallbacks.push(cb);
            return () => {
                const idx = invalidatedCallbacks.indexOf(cb);
                if (idx !== -1) invalidatedCallbacks.splice(idx, 1);
            };
        },
        addEventListener(
            target: EventTarget,
            type: string,
            handler: EventListenerOrEventListenerObject,
            options?: AddEventListenerOptions,
        ) {
            target.addEventListener(type, handler, { ...options, signal: controller.signal });
        },
    } as unknown as ContentScriptContext;

    const invalidate = () => {
        if (controller.signal.aborted) return;
        controller.abort();
        for (const cb of invalidatedCallbacks.splice(0)) cb();
    };

    return { ctx, invalidate };
}

describe("isSamePageNavigation", () => {
    test("treats hash-only changes as the same page and detects path, search, or origin changes", () => {
        expect(
            isSamePageNavigation(
                new URL("https://www.youtube.com/watch?v=I82j7AzMU80"),
                new URL("https://www.youtube.com/watch?v=I82j7AzMU80#comments"),
            ),
        ).toBe(true);
        expect(
            isSamePageNavigation(
                new URL("https://www.youtube.com/watch?v=I82j7AzMU80"),
                new URL("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
            ),
        ).toBe(false);
        expect(
            isSamePageNavigation(
                new URL("https://www.twitch.tv/directory"),
                new URL("https://www.twitch.tv/shroud"),
            ),
        ).toBe(false);
        expect(
            isSamePageNavigation(
                new URL("https://www.twitch.tv/shroud"),
                new URL("https://kick.com/shroud"),
            ),
        ).toBe(false);
    });
});

describe("content script entrypoint", () => {
    test("forwards path/search wxt:locationchange events, skips hash-only changes, and cleans up on invalidation", async () => {
        const requests: EstimateMediaMessage[] = [];
        messageCleanups.push(
            onBackgroundMessage("estimateMedia", ({ data }) => {
                requests.push(data);
                if (data.kind === "platform" && data.url.includes("twitch.tv")) {
                    return { success: true, data: SAMPLE_TWITCH_LIVE };
                }
                return { success: true, data: HIGH_BITRATE_VOD };
            }),
        );

        document.body.append(createVideo(1080));
        window.history.replaceState({}, "", "/");

        const { ctx, invalidate } = createFakeContentScriptContext();
        try {
            await contentScript.main(ctx);
            expect(requests).toHaveLength(0);

            dispatchLocationChange(
                "https://www.twitch.tv/directory",
                "https://www.twitch.tv/shroud",
            );
            await waitFor(() => {
                expect(getToastHost()).toBeInTheDocument();
            });
            expect(requests).toHaveLength(1);
            expect(requests[0]).toMatchObject({
                url: "https://www.twitch.tv/shroud",
                isFromPopup: false,
            });

            dispatchLocationChange(
                "https://www.twitch.tv/shroud",
                "https://www.twitch.tv/shroud#chat",
            );
            await Promise.resolve();
            expect(requests).toHaveLength(1);
            expect(getToastHost()).toBeInTheDocument();

            dispatchLocationChange(
                "https://www.youtube.com/watch?v=I82j7AzMU80",
                "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            );
            await waitFor(() => {
                expect(requests).toHaveLength(2);
            });
            expect(requests[1]).toMatchObject({
                kind: "platform",
                url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            });

            invalidate();
            expect(getToastHost()).not.toBeInTheDocument();

            dispatchLocationChange(
                "https://www.twitch.tv/directory",
                "https://www.twitch.tv/shroud",
            );
            await Promise.resolve();
            expect(requests).toHaveLength(2);
        } finally {
            invalidate();
        }
    });

    test("mounts hover preview on top-frame YouTube and dismisses it on wxt:locationchange", async () => {
        jest.useFakeTimers();
        await saveSettings({ hoverPreviewEnabled: true, toasterEnabled: false });
        await saveMediaCache("youtube", "dQw4w9WgXcQ", HIGH_BITRATE_VOD, 3600);
        window.history.replaceState({}, "", "/");

        const card = document.createElement("ytd-rich-item-renderer");
        card.innerHTML = `
            <ytd-thumbnail>
                <a id="thumbnail" href="/watch?v=dQw4w9WgXcQ"><img /></a>
            </ytd-thumbnail>
        `;
        document.body.append(card);
        card.querySelector("ytd-thumbnail")!.getBoundingClientRect = () =>
            new DOMRect(100, 200, 320, 180);

        const { ctx, invalidate } = createFakeContentScriptContext();
        try {
            await contentScript.main(ctx);

            fireEvent.pointerOver(card.querySelector("img")!);
            await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
            expect(getHoverHost()).toBeInTheDocument();

            dispatchLocationChange(
                "https://www.youtube.com/",
                "https://www.youtube.com/feed/subscriptions",
            );
            expect(getHoverHost()).not.toBeInTheDocument();
        } finally {
            invalidate();
        }
    });

    test("does not mount hover preview on non-YouTube pages or in iframes", async () => {
        jest.useFakeTimers();
        await saveSettings({ hoverPreviewEnabled: true, toasterEnabled: false });
        await saveMediaCache("youtube", "dQw4w9WgXcQ", HIGH_BITRATE_VOD, 3600);

        const card = document.createElement("ytd-rich-item-renderer");
        card.innerHTML = `
            <ytd-thumbnail>
                <a id="thumbnail" href="https://www.youtube.com/watch?v=dQw4w9WgXcQ"><img /></a>
            </ytd-thumbnail>
        `;
        document.body.append(card);
        card.querySelector("ytd-thumbnail")!.getBoundingClientRect = () =>
            new DOMRect(100, 200, 320, 180);

        // Non-YouTube page
        (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL(
            "https://www.twitch.tv/directory",
        );
        const twitchRun = createFakeContentScriptContext();
        try {
            await contentScript.main(twitchRun.ctx);
            fireEvent.pointerOver(card.querySelector("img")!);
            await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS + 100);
            expect(getHoverHost()).not.toBeInTheDocument();
        } finally {
            twitchRun.invalidate();
        }

        // YouTube iframe (window !== window.top)
        (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL(
            "https://www.youtube.com/",
        );
        const originalTopDescriptor = Object.getOwnPropertyDescriptor(window, "top");
        Object.defineProperty(window, "top", {
            value: {},
            configurable: true,
        });
        const iframeRun = createFakeContentScriptContext();
        try {
            await contentScript.main(iframeRun.ctx);
            fireEvent.pointerOver(card.querySelector("img")!);
            await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS + 100);
            expect(getHoverHost()).not.toBeInTheDocument();
        } finally {
            iframeRun.invalidate();
            if (originalTopDescriptor) {
                Object.defineProperty(window, "top", originalTopDescriptor);
            }
        }
    });
});
