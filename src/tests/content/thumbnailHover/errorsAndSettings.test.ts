import { describe, expect, jest, spyOn, test } from "bun:test";

import { saveMediaCache } from "@shared/extension/mediaCache";
import { saveSettings } from "@shared/extension/settings";
import { waitFor } from "@testing-library/dom";

import {
    HOVER_DELAY_MS,
    NEGATIVE_CACHE_TTL_MS,
    RATE_LIMIT_COOLDOWN_MS,
} from "@/entrypoints/content/hoverPreview";

import {
    createVideoCard,
    dispatchPointer,
    getStripShadow,
    getTierTexts,
    SAMPLE_VOD,
    setupThumbnailHoverHarness,
} from "./helpers";

const { mountController, stubEstimateMedia } = setupThumbnailHoverHarness();

describe("createThumbnailHoverController errors and settings", () => {
    test("shows muted note for restriction errors and reuses 5-minute negative cache until TTL expiry", async () => {
        const fetchedIds: string[] = [];
        stubEstimateMedia((data) => {
            if (data.kind !== "platform") throw new Error("Expected platform request");
            const id = new URL(data.url).searchParams.get("v") ?? "";
            fetchedIds.push(id);
            return { success: false, errorCode: "members_only", message: "Members only" };
        });

        const controller = mountController();

        const firstCard = createVideoCard("vid00000000");
        dispatchPointer("pointerover", firstCard.img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);

        await waitFor(() => {
            expect(getStripShadow()?.querySelector(".note")).toHaveTextContent(
                "Members-only content",
            );
        });
        expect(fetchedIds).toEqual(["vid00000000"]);

        // Re-hovering within 5 minutes reuses negative cache with 0 network calls
        controller.dismiss();
        dispatchPointer("pointerover", firstCard.img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(getStripShadow()?.querySelector(".note")).toHaveTextContent(
                "Members-only content",
            );
        });
        expect(fetchedIds).toEqual(["vid00000000"]);

        // After 5-minute TTL expires, re-hovering fetches again
        controller.dismiss();
        await jest.advanceTimersByTimeAsync(NEGATIVE_CACHE_TTL_MS + 1);
        dispatchPointer("pointerover", firstCard.img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(fetchedIds).toEqual(["vid00000000", "vid00000000"]);
        });
    });

    test("hides silently on network_error without negative-caching", async () => {
        let fetchCount = 0;
        stubEstimateMedia(() => {
            fetchCount++;
            return { success: false, errorCode: "network_error", message: "Failed to fetch" };
        });

        mountController();

        const { img } = createVideoCard("dQw4w9WgXcQ");
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);

        await waitFor(() => {
            expect(fetchCount).toBe(1);
        });
        await waitFor(() => {
            expect(getStripShadow()).toBeNull();
        });

        // Second hover tries again because network_error is not negative-cached
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(fetchCount).toBe(2);
        });
        await waitFor(() => {
            expect(getStripShadow()).toBeNull();
        });
    });

    test("rate_limited shows paused note and pauses fresh fetches for 5 minutes while cached videos still work", async () => {
        const fetchedUrls: string[] = [];
        await saveMediaCache("youtube", "cached12345", SAMPLE_VOD, 600);
        stubEstimateMedia((data) => {
            if (data.kind === "platform") fetchedUrls.push(data.url);
            if (fetchedUrls.length === 1) {
                return { success: false, errorCode: "rate_limited", message: "HTTP 429" };
            }
            return { success: true, data: SAMPLE_VOD };
        });

        const controller = mountController();

        const uncached1 = createVideoCard("uncached001");
        const uncached2 = createVideoCard("uncached002");
        const cachedCard = createVideoCard("cached12345");

        // First uncached hover hits 429 -> shows rate-limited note and starts cooldown
        dispatchPointer("pointerover", uncached1.img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(getStripShadow()?.querySelector(".note")).toHaveTextContent("Too many requests");
        });
        expect(fetchedUrls).toHaveLength(1);

        // Another uncached hover during cooldown shows the paused note without fetching
        dispatchPointer("pointerover", uncached2.img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(getStripShadow()?.querySelector(".note")).toHaveTextContent("Too many requests");
        });
        expect(fetchedUrls).toHaveLength(1);

        // Cached video still renders during cooldown with zero network calls
        dispatchPointer("pointerover", cachedCard.img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(getTierTexts()).toHaveLength(4);
        });
        expect(fetchedUrls).toHaveLength(1);

        // After 5-minute cooldown expires, fresh fetches resume
        controller.dismiss();
        await jest.advanceTimersByTimeAsync(RATE_LIMIT_COOLDOWN_MS + 1);
        dispatchPointer("pointerover", uncached2.img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(getTierTexts()).toHaveLength(4);
        });
        expect(fetchedUrls).toHaveLength(2);
    });

    test("reads hoverPreviewEnabled dynamically on each hover and skips fetches while disabled", async () => {
        let fetchCount = 0;
        stubEstimateMedia(() => {
            fetchCount++;
            return { success: true, data: SAMPLE_VOD };
        });

        const controller = mountController();

        const { img } = createVideoCard("dQw4w9WgXcQ");
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(getStripShadow()).not.toBeNull();
        });
        expect(fetchCount).toBe(1);

        // Disabling hoverPreviewEnabled blocks subsequent hovers without fetching
        controller.dismiss();
        await saveSettings({ hoverPreviewEnabled: false });
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await Promise.resolve();
        expect(getStripShadow()).toBeNull();
        expect(fetchCount).toBe(1);

        // Re-enabling restores hover preview on the next hover
        await saveSettings({ hoverPreviewEnabled: true });
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(getStripShadow()).not.toBeNull();
        });
        expect(fetchCount).toBe(2);
    });

    test("bails safely without rendering or fetching when getSettings rejects", async () => {
        let fetchCount = 0;
        stubEstimateMedia(() => {
            fetchCount++;
            return { success: true, data: SAMPLE_VOD };
        });
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        const storageGetSpy = spyOn(chrome.storage.sync, "get").mockImplementationOnce(() =>
            Promise.reject(new Error("storage unavailable")),
        );

        try {
            mountController();

            const { img } = createVideoCard("dQw4w9WgXcQ");
            dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
            await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
            await waitFor(() => {
                expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
            });
            expect(getStripShadow()).toBeNull();
            expect(fetchCount).toBe(0);

            // Recovers cleanly once storage reads resolve again
            dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
            await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
            await waitFor(() => {
                expect(getStripShadow()).not.toBeNull();
            });
            expect(fetchCount).toBe(1);
        } finally {
            storageGetSpy.mockRestore();
            consoleErrorSpy.mockRestore();
        }
    });
});
