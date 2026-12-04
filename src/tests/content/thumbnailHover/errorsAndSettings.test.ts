import { describe, expect, jest, test } from "bun:test";

import type { SettingsMap } from "@app-types/types";
import { MediaEstimateError } from "@lib/mediaEstimateError";
import { waitFor } from "@testing-library/dom";

import {
    HOVER_DELAY_MS,
    NEGATIVE_CACHE_MAX_ENTRIES,
    NEGATIVE_CACHE_TTL_MS,
    RATE_LIMIT_COOLDOWN_MS,
} from "@/entrypoints/content/hoverPreview/thumbnailHover";

import {
    createVideoCard,
    DEFAULT_SETTINGS,
    dispatchPointer,
    getStripShadow,
    getTierTexts,
    SAMPLE_VOD,
    setupThumbnailHoverHarness,
} from "./helpers";

const { mountController } = setupThumbnailHoverHarness();

describe("createThumbnailHoverController errors and settings", () => {
    test("shows muted note for restriction errors, reuses 5-minute negative cache, and bounds cache to 100 entries", async () => {
        const fetchedIds: string[] = [];

        const controller = mountController({
            getSettings: async () => DEFAULT_SETTINGS,
            watchSettings: () => () => {},
            getMediaCache: async () => null,
            requestMediaEstimate: async (url) => {
                const id = new URL(url).searchParams.get("v") ?? "";
                fetchedIds.push(id);
                throw new MediaEstimateError("members_only", "Members only");
            },
        });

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

        // Filling 100 more unique failing entries evicts vid00000000 from the bounded cache
        for (let i = 1; i <= NEGATIVE_CACHE_MAX_ENTRIES; i++) {
            const id = `vid${String(i).padStart(8, "0")}`;
            const nextCard = createVideoCard(id);
            controller.dismiss();
            dispatchPointer("pointerover", nextCard.img, { clientX: 200, clientY: 250 });
            await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
            await waitFor(() => {
                expect(fetchedIds).toHaveLength(i + 1);
            });
            nextCard.card.remove();
        }

        // First video was evicted so re-hovering triggers a fresh fetch
        controller.dismiss();
        dispatchPointer("pointerover", firstCard.img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(fetchedIds).toHaveLength(NEGATIVE_CACHE_MAX_ENTRIES + 2);
        });

        // After 5-minute TTL expires, re-hovering fetches again
        controller.dismiss();
        await jest.advanceTimersByTimeAsync(NEGATIVE_CACHE_TTL_MS + 1);
        dispatchPointer("pointerover", firstCard.img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(fetchedIds).toHaveLength(NEGATIVE_CACHE_MAX_ENTRIES + 3);
        });
    });

    test("hides silently on network_error without negative-caching", async () => {
        let fetchCount = 0;

        mountController({
            getSettings: async () => DEFAULT_SETTINGS,
            watchSettings: () => () => {},
            getMediaCache: async () => null,
            requestMediaEstimate: async () => {
                fetchCount++;
                throw new MediaEstimateError("network_error", "Failed to fetch");
            },
        });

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

        const controller = mountController({
            getSettings: async () => DEFAULT_SETTINGS,
            watchSettings: () => () => {},
            getMediaCache: async (_platform, id) => (id === "cached12345" ? SAMPLE_VOD : null),
            requestMediaEstimate: async (url) => {
                fetchedUrls.push(url);
                if (fetchedUrls.length === 1) {
                    throw new MediaEstimateError("rate_limited", "HTTP 429");
                }
                return SAMPLE_VOD;
            },
        });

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

    test("watchSettings disabling hoverPreviewEnabled immediately hides strip and blocks future hovers", async () => {
        let onSettingsChange: ((settings: SettingsMap) => void) | undefined;

        mountController({
            getSettings: async () => DEFAULT_SETTINGS,
            watchSettings: (cb) => {
                onSettingsChange = cb;
                return () => {};
            },
            getMediaCache: async () => SAMPLE_VOD,
        });

        const { img } = createVideoCard("dQw4w9WgXcQ");
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(getStripShadow()).not.toBeNull();
        });

        // Toggling off immediately hides the strip
        onSettingsChange?.({ ...DEFAULT_SETTINGS, hoverPreviewEnabled: false });
        expect(getStripShadow()).toBeNull();

        // Future hovers are ignored while disabled
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        expect(getStripShadow()).toBeNull();

        // Toggling back on restores hover preview
        onSettingsChange?.({ ...DEFAULT_SETTINGS, hoverPreviewEnabled: true });
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(getStripShadow()).not.toBeNull();
        });
    });
});
