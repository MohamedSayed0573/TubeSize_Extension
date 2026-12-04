import { describe, expect, jest, test } from "bun:test";

import type { MediaEstimate } from "@app-types/platforms.types";
import { setPopupIncludeAudio } from "@lib/settings";
import { fireEvent, waitFor } from "@testing-library/dom";

import { HOVER_DELAY_MS } from "@/entrypoints/content/hoverPreview/thumbnailHover";

import {
    createVideoCard,
    DEFAULT_SETTINGS,
    dispatchPointer,
    getStripShadow,
    getTierTexts,
    mockRect,
    SAMPLE_LIVE,
    SAMPLE_VOD,
    setupThumbnailHoverHarness,
} from "./helpers";

const { mountController } = setupThumbnailHoverHarness();

describe("createThumbnailHoverController preview and dismissal", () => {
    test("leaving before 800ms fires zero fetches and renders nothing", async () => {
        let fetchCount = 0;

        mountController({
            getSettings: async () => DEFAULT_SETTINGS,
            watchSettings: () => () => {},
            getMediaCache: async () => null,
            requestMediaEstimate: async () => {
                fetchCount++;
                return SAMPLE_VOD;
            },
        });

        const { img } = createVideoCard("dQw4w9WgXcQ");
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS - 1);

        dispatchPointer("pointerout", img, {
            relatedTarget: document.body,
            clientX: 10,
            clientY: 10,
        });
        await jest.advanceTimersByTimeAsync(500);

        expect(fetchCount).toBe(0);
        expect(getStripShadow()).toBeNull();
    });

    test("cached hit at 800ms fires zero fetches and always includes audio regardless of popup includeAudio", async () => {
        let fetchCount = 0;
        await setPopupIncludeAudio(false);

        mountController({
            getSettings: async () => DEFAULT_SETTINGS,
            watchSettings: () => () => {},
            getMediaCache: async (_platform, id) => (id === "dQw4w9WgXcQ" ? SAMPLE_VOD : null),
            requestMediaEstimate: async () => {
                fetchCount++;
                return SAMPLE_VOD;
            },
        });

        const { img } = createVideoCard("dQw4w9WgXcQ");
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);

        await waitFor(() => {
            expect(getTierTexts()).toHaveLength(4);
        });
        expect(fetchCount).toBe(0);
        expect(getTierTexts()).toEqual([
            { label: "1080p", value: "190 MB" },
            { label: "720p", value: "100 MB" },
            { label: "480p", value: "55 MB" },
            { label: "360p", value: "30 MB" },
        ]);
    });

    test("uncached hover shows Estimating... then renders 4 tiers, and renders live dot for live estimates", async () => {
        let resolveEstimate: ((value: MediaEstimate) => void) | undefined;
        const calls: Array<{ url: string; isFromPopup?: boolean }> = [];

        const controller = mountController({
            getSettings: async () => DEFAULT_SETTINGS,
            watchSettings: () => () => {},
            getMediaCache: async () => null,
            requestMediaEstimate: (url, opts) => {
                calls.push({ url, isFromPopup: opts?.isFromPopup });
                return new Promise((resolve) => {
                    resolveEstimate = resolve;
                });
            },
        });

        const { img } = createVideoCard("dQw4w9WgXcQ");
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);

        await waitFor(() => {
            expect(getStripShadow()?.querySelector(".loading-text")).toHaveTextContent(
                "Estimating…",
            );
        });
        expect(calls).toEqual([
            { url: "https://youtube.com/watch?v=dQw4w9WgXcQ", isFromPopup: false },
        ]);

        resolveEstimate?.(SAMPLE_VOD);
        await waitFor(() => {
            expect(getTierTexts()).toHaveLength(4);
        });
        expect(getStripShadow()?.querySelector(".live-dot")).not.toBeInTheDocument();
        expect(getTierTexts()).toEqual([
            { label: "1080p", value: "190 MB" },
            { label: "720p", value: "100 MB" },
            { label: "480p", value: "55 MB" },
            { label: "360p", value: "30 MB" },
        ]);

        controller.dismiss();
        const liveCard = createVideoCard("jfKfPfyJRdk", 450);
        dispatchPointer("pointerover", liveCard.img, { clientX: 200, clientY: 500 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(calls).toHaveLength(2);
        });

        resolveEstimate?.(SAMPLE_LIVE);
        await waitFor(() => {
            expect(getStripShadow()?.querySelector(".live-dot")).toBeInTheDocument();
        });
        expect(getTierTexts()).toEqual([
            { label: "1080p", value: "1.8 GB/hour" },
            { label: "720p", value: "900 MB/hour" },
        ]);
    });

    test("ytd-video-preview handoff keeps timer and strip alive until real exit, while moving to channel name dismisses", async () => {
        mountController({
            getSettings: async () => DEFAULT_SETTINGS,
            watchSettings: () => () => {},
            getMediaCache: async () => SAMPLE_VOD,
        });

        const { img, channel } = createVideoCard("dQw4w9WgXcQ");
        const preview = document.createElement("ytd-video-preview");
        const previewInner = document.createElement("div");
        preview.append(previewInner);
        document.body.append(preview);

        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(400);

        // Handoff into YouTube's hover video preview overlay keeps the pending timer alive
        dispatchPointer("pointerout", img, {
            relatedTarget: previewInner,
            clientX: 200,
            clientY: 250,
        });
        await jest.advanceTimersByTimeAsync(400);

        await waitFor(() => {
            expect(getTierTexts()).toHaveLength(4);
        });

        // Moving inside the overlay keeps the visible strip alive
        dispatchPointer("pointerout", previewInner, {
            relatedTarget: preview,
            clientX: 210,
            clientY: 260,
        });
        expect(getStripShadow()).not.toBeNull();

        // Real exit off the preview overlay dismisses the strip
        dispatchPointer("pointerout", preview, {
            relatedTarget: document.body,
            clientX: 10,
            clientY: 10,
        });
        expect(getStripShadow()).toBeNull();

        // Hover again, become visible, then move to the channel link in the same card -> dismisses
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(getStripShadow()).not.toBeNull();
        });

        dispatchPointer("pointerout", img, {
            relatedTarget: channel,
            clientX: 140,
            clientY: 430,
        });
        expect(getStripShadow()).toBeNull();
    });

    test("dismisses immediately on scroll, wheel, pointerdown, Escape, blur, visibilitychange, and dismiss()", async () => {
        const controller = mountController({
            getSettings: async () => DEFAULT_SETTINGS,
            watchSettings: () => () => {},
            getMediaCache: async () => SAMPLE_VOD,
        });

        const { img } = createVideoCard("dQw4w9WgXcQ");

        const triggers: Array<() => void> = [
            () => fireEvent.scroll(window),
            () => fireEvent.wheel(window),
            () => fireEvent.pointerDown(window),
            () => fireEvent.keyDown(window, { key: "Escape" }),
            () => fireEvent.blur(window),
            () => fireEvent(document, new Event("visibilitychange")),
            () => controller.dismiss(),
        ];

        for (const trigger of triggers) {
            dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
            await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
            await waitFor(() => {
                expect(getStripShadow()).not.toBeNull();
            });

            // Non-Escape key does not dismiss
            fireEvent.keyDown(window, { key: "Enter" });
            expect(getStripShadow()).not.toBeNull();

            trigger();
            expect(getStripShadow()).toBeNull();
        }
    });

    test("dismisses on exact right/bottom boundary exit and when moving into an external overlapping element", async () => {
        let fetchCount = 0;

        mountController({
            getSettings: async () => DEFAULT_SETTINGS,
            watchSettings: () => () => {},
            getMediaCache: async () => null,
            requestMediaEstimate: async () => {
                fetchCount++;
                return SAMPLE_VOD;
            },
        });

        const { card, thumb, img } = createVideoCard("dQw4w9WgXcQ", 200);
        const overlayBtn = document.createElement("div");
        thumb.append(overlayBtn);
        const masthead = document.createElement("header");
        document.body.append(masthead);

        // Exiting at exact right edge (100 + 320 = 420) before 800ms cancels the timer
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(200);
        dispatchPointer("pointerout", img, {
            relatedTarget: card,
            clientX: 420,
            clientY: 250,
        });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        expect(fetchCount).toBe(0);
        expect(getStripShadow()).toBeNull();

        // Hover to visible, moving into an internal card overlay inside thumb bounds stays alive
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(getStripShadow()).not.toBeNull();
        });
        dispatchPointer("pointerout", img, {
            relatedTarget: overlayBtn,
            clientX: 210,
            clientY: 260,
        });
        expect(getStripShadow()).not.toBeNull();

        // Moving into external overlapping masthead dismisses even when pointer is inside thumb rect
        dispatchPointer("pointerout", overlayBtn, {
            relatedTarget: masthead,
            clientX: 210,
            clientY: 220,
        });
        expect(getStripShadow()).toBeNull();
    });

    test("falls back to visible titleEl when thumbEl is hidden or scrolled behind the header, and skips zero-sized targets", async () => {
        const anchoredRects: DOMRect[] = [];

        const controller = mountController({
            getSettings: async () => DEFAULT_SETTINGS,
            watchSettings: () => () => {},
            getMediaCache: async () => SAMPLE_VOD,
            renderStrip: (_view, anchorRect) => {
                anchoredRects.push(anchorRect);
            },
        });

        // Case 1: hidden 0x0 thumbEl falls back to visible titleEl
        const hiddenThumbCard = createVideoCard("hidden00001");
        mockRect(hiddenThumbCard.thumb, { left: 0, top: 0, width: 0, height: 0 });
        mockRect(hiddenThumbCard.title, { left: 500, top: 460, width: 220, height: 20 });
        dispatchPointer("pointerover", hiddenThumbCard.title, { clientX: 520, clientY: 470 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(anchoredRects).toHaveLength(1);
        });
        expect(anchoredRects[0]?.left).toBe(500);
        expect(anchoredRects[0]?.top).toBe(460);

        // Case 2: thumbnail scrolled behind 64px header falls back to visible titleEl below header
        controller.dismiss();
        const scrolledCard = createVideoCard("scroll00002");
        mockRect(scrolledCard.thumb, { left: 400, top: -170, width: 320, height: 180 });
        mockRect(scrolledCard.title, { left: 400, top: 60, width: 320, height: 20 });
        dispatchPointer("pointerover", scrolledCard.title, { clientX: 450, clientY: 70 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(anchoredRects).toHaveLength(2);
        });
        expect(anchoredRects[1]?.top).toBe(60);

        // Case 3: both thumbEl and titleEl zero-sized -> skips rendering
        controller.dismiss();
        const zeroCard = createVideoCard("zero0000003");
        mockRect(zeroCard.thumb, { left: 0, top: 0, width: 0, height: 0 });
        mockRect(zeroCard.title, { left: 0, top: 0, width: 0, height: 0 });
        dispatchPointer("pointerover", zeroCard.title, { clientX: 0, clientY: 0 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await Promise.resolve();
        expect(anchoredRects).toHaveLength(2);
    });
});
