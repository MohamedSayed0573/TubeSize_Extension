import { describe, expect, jest, test } from "bun:test";

import type { MediaEstimate } from "@app-types/platforms.types";
import { saveMediaCache } from "@shared/extension/mediaCache";
import { fireEvent } from "@testing-library/dom";

import { HOVER_DELAY_MS } from "@/entrypoints/content/hoverPreview";
import { onBackgroundMessage } from "@/messaging";
import { savePopupPrefs } from "@/ui/popupPrefs";

import { waitFor } from "../../waitFor";
import {
    createVideoCard,
    dispatchPointer,
    getStripShadow,
    getTierTexts,
    mockRect,
    SAMPLE_LIVE,
    SAMPLE_VOD,
    setupThumbnailHoverHarness,
} from "./helpers";

const { mountController, stubEstimateMedia } = setupThumbnailHoverHarness();

describe("createThumbnailHoverController preview and dismissal", () => {
    test("leaving before 800ms fires zero fetches and renders nothing", async () => {
        let fetchCount = 0;
        stubEstimateMedia(() => {
            fetchCount++;
            return { success: true, data: SAMPLE_VOD };
        });

        mountController();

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
        await savePopupPrefs({ includeAudio: false });
        await saveMediaCache("youtube", "dQw4w9WgXcQ", SAMPLE_VOD, 600);
        stubEstimateMedia(() => {
            fetchCount++;
            return { success: true, data: SAMPLE_VOD };
        });

        mountController();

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

        stubEstimateMedia((data) => {
            if (data.kind !== "platform") throw new Error("Expected platform request");
            calls.push({ url: data.url, isFromPopup: data.isFromPopup });
            return new Promise((resolve) => {
                resolveEstimate = (estimate) => resolve({ success: true, data: estimate });
            });
        });

        const controller = mountController();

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
        await saveMediaCache("youtube", "dQw4w9WgXcQ", SAMPLE_VOD, 600);
        mountController();

        const { img, channel } = createVideoCard("dQw4w9WgXcQ");
        const preview = document.createElement("ytd-video-preview");
        const previewInner = document.createElement("div");
        preview.append(previewInner);
        document.body.append(preview);

        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(400);

        dispatchPointer("pointerout", img, {
            relatedTarget: previewInner,
            clientX: 200,
            clientY: 250,
        });
        await jest.advanceTimersByTimeAsync(400);

        await waitFor(() => {
            expect(getTierTexts()).toHaveLength(4);
        });

        dispatchPointer("pointerout", previewInner, {
            relatedTarget: preview,
            clientX: 210,
            clientY: 260,
        });
        expect(getStripShadow()).not.toBeNull();

        dispatchPointer("pointerout", preview, {
            relatedTarget: document.body,
            clientX: 10,
            clientY: 10,
        });
        expect(getStripShadow()).toBeNull();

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

    test("leaving a loading preview cancels its request, and leaving a finished one does not", async () => {
        const requestIds: Array<string | undefined> = [];
        const cancelledIds: string[] = [];
        stubEstimateMedia((data) => {
            requestIds.push(data.kind === "platform" ? data.requestId : undefined);
            return requestIds.length === 1
                ? new Promise(() => {})
                : { success: true, data: SAMPLE_VOD };
        });
        onBackgroundMessage("cancelEstimate", ({ data }) => {
            cancelledIds.push(data.requestId);
            return { success: true, data: null };
        });
        const controller = mountController();
        const { img } = createVideoCard("dQw4w9WgXcQ");

        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(requestIds).toHaveLength(1);
        });
        controller.dismiss();
        await waitFor(() => {
            expect(cancelledIds).toEqual([requestIds[0]!]);
        });

        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(getTierTexts()).toHaveLength(4);
        });
        controller.dismiss();
        await jest.advanceTimersByTimeAsync(100);
        expect(cancelledIds).toHaveLength(1);
    });

    test("dismisses immediately on scroll, wheel, pointerdown, Escape, blur, visibilitychange, and dismiss()", async () => {
        await saveMediaCache("youtube", "dQw4w9WgXcQ", SAMPLE_VOD, 600);
        const controller = mountController();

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

            fireEvent.keyDown(window, { key: "Enter" });
            expect(getStripShadow()).not.toBeNull();

            trigger();
            expect(getStripShadow()).toBeNull();
        }
    });

    test("dismisses on exact right/bottom boundary exit and when moving into an external overlapping element", async () => {
        let fetchCount = 0;
        stubEstimateMedia(() => {
            fetchCount++;
            return { success: true, data: SAMPLE_VOD };
        });

        mountController();

        const { card, thumb, img } = createVideoCard("dQw4w9WgXcQ", 200);
        const overlayBtn = document.createElement("div");
        thumb.append(overlayBtn);
        const masthead = document.createElement("header");
        document.body.append(masthead);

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

        dispatchPointer("pointerout", overlayBtn, {
            relatedTarget: masthead,
            clientX: 210,
            clientY: 220,
        });
        expect(getStripShadow()).toBeNull();
    });

    test("falls back to visible titleEl when thumbEl is hidden or scrolled behind the header, and skips zero-sized targets", async () => {
        await saveMediaCache("youtube", "hidden00001", SAMPLE_VOD, 600);
        await saveMediaCache("youtube", "scroll00002", SAMPLE_VOD, 600);
        await saveMediaCache("youtube", "zero0000003", SAMPLE_VOD, 600);

        const controller = mountController();

        const hiddenThumbCard = createVideoCard("hidden00001");
        mockRect(hiddenThumbCard.thumb, { left: 0, top: 0, width: 0, height: 0 });
        mockRect(hiddenThumbCard.title, { left: 500, top: 460, width: 220, height: 20 });
        dispatchPointer("pointerover", hiddenThumbCard.title, { clientX: 520, clientY: 470 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(getStripShadow()?.querySelector(".strip")).not.toBeNull();
        });
        const host = document.querySelector<HTMLElement>("#TubeSize-Hover-Host");
        expect(host?.style.left).toBe("490px");
        expect(host?.style.top).toBe("422px");

        controller.dismiss();
        const scrolledCard = createVideoCard("scroll00002");
        mockRect(scrolledCard.thumb, { left: 400, top: -170, width: 320, height: 180 });
        mockRect(scrolledCard.title, { left: 400, top: 60, width: 320, height: 20 });
        dispatchPointer("pointerover", scrolledCard.title, { clientX: 450, clientY: 70 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(getStripShadow()?.querySelector(".strip")).not.toBeNull();
        });
        expect(document.querySelector<HTMLElement>("#TubeSize-Hover-Host")?.style.top).toBe("86px");

        controller.dismiss();
        const zeroCard = createVideoCard("zero0000003");
        mockRect(zeroCard.thumb, { left: 0, top: 0, width: 0, height: 0 });
        mockRect(zeroCard.title, { left: 0, top: 0, width: 0, height: 0 });
        dispatchPointer("pointerover", zeroCard.title, { clientX: 0, clientY: 0 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await Promise.resolve();
        expect(getStripShadow()).toBeNull();
    });
});
