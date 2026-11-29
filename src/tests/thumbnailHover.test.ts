import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type {
    LiveMediaEstimate,
    MediaEstimate,
    VodMediaEstimate,
} from "@app-types/platforms.types";
import type { SettingsMap } from "@app-types/types";
import { MediaEstimateError } from "@lib/mediaEstimateError";
import { waitFor } from "@testing-library/dom";

import { unmountHoverStrip } from "@/entrypoints/content/hoverPreview/hoverStrip";
import {
    createThumbnailHoverController,
    HOVER_DELAY_MS,
    NEGATIVE_CACHE_MAX_ENTRIES,
    NEGATIVE_CACHE_TTL_MS,
    RATE_LIMIT_COOLDOWN_MS,
    type ThumbnailHoverController,
} from "@/entrypoints/content/hoverPreview/thumbnailHover";
import { setLanguage } from "@/i18n/language";

type FakeTimerEntry = {
    id: number;
    runAt: number;
    fn: () => void;
    cleared: boolean;
};

function createFakeClock(startMs = 1_000_000) {
    let currentMs = startMs;
    let nextId = 1;
    const timers: FakeTimerEntry[] = [];

    const setTimer = (fn: () => void, ms: number) => {
        const entry: FakeTimerEntry = {
            id: nextId++,
            runAt: currentMs + ms,
            fn,
            cleared: false,
        };
        timers.push(entry);
        return entry.id as unknown as ReturnType<typeof setTimeout>;
    };

    const clearTimer = (id: ReturnType<typeof setTimeout>) => {
        const numericId = id as unknown as number;
        const entry = timers.find((timer) => timer.id === numericId);
        if (entry) entry.cleared = true;
    };

    const advance = async (ms: number) => {
        currentMs += ms;
        const ready = timers
            .filter((timer) => !timer.cleared && timer.runAt <= currentMs)
            .toSorted((a, b) => a.runAt - b.runAt);
        for (const timer of ready) {
            if (timer.cleared) continue;
            timer.cleared = true;
            timer.fn();
        }
        await Promise.resolve();
        await Promise.resolve();
    };

    return {
        now: () => currentMs,
        setTimer,
        clearTimer,
        advance,
    };
}

function mockRect(el: Element, rect: { left: number; top: number; width: number; height: number }) {
    const domRect: DOMRect = {
        x: rect.left,
        y: rect.top,
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        right: rect.left + rect.width,
        bottom: rect.top + rect.height,
        toJSON: () => ({}),
    };
    el.getBoundingClientRect = () => domRect;
}

function createVideoCard(mediaId: string, offsetY = 200) {
    const card = document.createElement("ytd-rich-item-renderer");
    card.innerHTML = `
        <ytd-thumbnail>
            <a id="thumbnail" href="/watch?v=${mediaId}">
                <img src="https://i.ytimg.com/vi/${mediaId}/hqdefault.jpg" />
            </a>
        </ytd-thumbnail>
        <div class="meta">
            <a id="video-title-link" href="/watch?v=${mediaId}">Video ${mediaId}</a>
            <a class="channel-link" href="/@Creator">Creator</a>
        </div>
    `;
    document.body.append(card);

    const thumb = card.querySelector("ytd-thumbnail")!;
    const img = card.querySelector("img")!;
    const title = card.querySelector("a#video-title-link")!;
    const channel = card.querySelector("a.channel-link")!;
    mockRect(thumb, { left: 100, top: offsetY, width: 320, height: 180 });
    mockRect(title, { left: 100, top: offsetY + 190, width: 300, height: 28 });

    return { card, thumb, img, title, channel };
}

function dispatchPointer(
    type: "pointerover" | "pointerout",
    target: EventTarget,
    options: { relatedTarget?: EventTarget | null; clientX?: number; clientY?: number } = {},
) {
    const event = new PointerEvent(type, {
        bubbles: true,
        relatedTarget: options.relatedTarget ?? null,
        clientX: options.clientX ?? 0,
        clientY: options.clientY ?? 0,
    });
    target.dispatchEvent(event);
}

const DEFAULT_SETTINGS: SettingsMap = {
    toasterEnabled: true,
    toasterThreshold: 500,
    cacheTTL: 259_200,
    advancedView: false,
    includeAudio: true,
    hoverPreviewEnabled: true,
};

const SAMPLE_VOD: VodMediaEstimate = {
    platform: "youtube",
    contentType: "vod",
    title: "Sample VOD",
    durationSeconds: 600,
    channelName: "Creator",
    audio: {
        formatId: 251,
        sizeBytes: 10_000_000,
        bytesPerSecond: 16_000,
        itags: [{ formatId: 251, codec: "opus", sizeBytes: 10_000_000 }],
    },
    formats: [
        {
            kind: "vod",
            formatId: 313,
            resolution: 2160,
            sizeBytes: 500_000_000,
            sizePerSecondBytes: 833_333,
        },
        {
            kind: "vod",
            formatId: 137,
            resolution: 1080,
            sizeBytes: 180_000_000,
            sizePerSecondBytes: 300_000,
        },
        {
            kind: "vod",
            formatId: 136,
            resolution: 720,
            sizeBytes: 90_000_000,
            sizePerSecondBytes: 150_000,
        },
        {
            kind: "vod",
            formatId: 135,
            resolution: 480,
            sizeBytes: 45_000_000,
            sizePerSecondBytes: 75_000,
        },
        {
            kind: "vod",
            formatId: 134,
            resolution: 360,
            sizeBytes: 20_000_000,
            sizePerSecondBytes: 33_333,
        },
    ],
};

const SAMPLE_LIVE: LiveMediaEstimate = {
    platform: "youtube",
    contentType: "live",
    title: "Live Stream",
    channelName: "Live Creator",
    formats: [
        { kind: "live", formatId: 303, resolution: 1080, sizePerSecondBytes: 500_000 },
        { kind: "live", formatId: 302, resolution: 720, sizePerSecondBytes: 250_000 },
    ],
};

function getStripShadow(): ShadowRoot | null {
    return document.querySelector("#TubeSize-Hover-Host")?.shadowRoot ?? null;
}

function getTierTexts(): Array<{ label: string; value: string }> {
    const tiers = [...(getStripShadow()?.querySelectorAll(".tier") ?? [])];
    return tiers.map((tier) => ({
        label: tier.querySelector(".tier-label")?.textContent ?? "",
        value: tier.querySelector(".tier-value")?.textContent ?? "",
    }));
}

let controller: ThumbnailHoverController | undefined;

beforeEach(async () => {
    await setLanguage("en");
});

afterEach(() => {
    controller?.dispose();
    controller = undefined;
    unmountHoverStrip();
});

describe("createThumbnailHoverController", () => {
    test("leaving before 800ms fires zero fetches and renders nothing", async () => {
        const clock = createFakeClock();
        let fetchCount = 0;

        controller = createThumbnailHoverController({
            getSettings: async () => DEFAULT_SETTINGS,
            watchSettings: () => () => {},
            getMediaCache: async () => null,
            requestMediaEstimate: async () => {
                fetchCount++;
                return SAMPLE_VOD;
            },
            now: clock.now,
            setTimer: clock.setTimer,
            clearTimer: clock.clearTimer,
        });

        const { img } = createVideoCard("dQw4w9WgXcQ");
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await clock.advance(HOVER_DELAY_MS - 1);

        dispatchPointer("pointerout", img, {
            relatedTarget: document.body,
            clientX: 10,
            clientY: 10,
        });
        await clock.advance(500);

        expect(fetchCount).toBe(0);
        expect(getStripShadow()).toBeNull();
    });

    test("cached hit at 800ms fires zero fetches and respects includeAudio", async () => {
        const clock = createFakeClock();
        let fetchCount = 0;
        let currentSettings: SettingsMap = { ...DEFAULT_SETTINGS, includeAudio: true };
        let onSettingsChange: ((settings: SettingsMap) => void) | undefined;

        controller = createThumbnailHoverController({
            getSettings: async () => currentSettings,
            watchSettings: (cb) => {
                onSettingsChange = cb;
                return () => {};
            },
            getMediaCache: async (_platform, id) => (id === "dQw4w9WgXcQ" ? SAMPLE_VOD : null),
            requestMediaEstimate: async () => {
                fetchCount++;
                return SAMPLE_VOD;
            },
            now: clock.now,
            setTimer: clock.setTimer,
            clearTimer: clock.clearTimer,
        });

        const { img } = createVideoCard("dQw4w9WgXcQ");
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await clock.advance(HOVER_DELAY_MS);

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

        controller.dismiss();
        currentSettings = { ...DEFAULT_SETTINGS, includeAudio: false };
        onSettingsChange?.(currentSettings);

        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await clock.advance(HOVER_DELAY_MS);

        await waitFor(() => {
            expect(getTierTexts()).toEqual([
                { label: "1080p", value: "180 MB" },
                { label: "720p", value: "90 MB" },
                { label: "480p", value: "45 MB" },
                { label: "360p", value: "20 MB" },
            ]);
        });
        expect(fetchCount).toBe(0);
    });

    test("uncached hover shows Estimating... then renders 4 tiers, and renders live dot for live estimates", async () => {
        const clock = createFakeClock();
        let resolveEstimate: ((value: MediaEstimate) => void) | undefined;
        const calls: Array<{ url: string; isFromPopup?: boolean }> = [];

        controller = createThumbnailHoverController({
            getSettings: async () => ({ ...DEFAULT_SETTINGS, includeAudio: false }),
            watchSettings: () => () => {},
            getMediaCache: async () => null,
            requestMediaEstimate: (url, opts) => {
                calls.push({ url, isFromPopup: opts?.isFromPopup });
                return new Promise((resolve) => {
                    resolveEstimate = resolve;
                });
            },
            now: clock.now,
            setTimer: clock.setTimer,
            clearTimer: clock.clearTimer,
        });

        const { img } = createVideoCard("dQw4w9WgXcQ");
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await clock.advance(HOVER_DELAY_MS);

        await waitFor(() => {
            expect(getStripShadow()?.querySelector(".loading-text")?.textContent).toBe(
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
        expect(getStripShadow()?.querySelector(".live-dot")).toBeNull();
        expect(getTierTexts()).toEqual([
            { label: "1080p", value: "180 MB" },
            { label: "720p", value: "90 MB" },
            { label: "480p", value: "45 MB" },
            { label: "360p", value: "20 MB" },
        ]);

        controller.dismiss();
        const liveCard = createVideoCard("jfKfPfyJRdk", 450);
        dispatchPointer("pointerover", liveCard.img, { clientX: 200, clientY: 500 });
        await clock.advance(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(calls).toHaveLength(2);
        });

        resolveEstimate?.(SAMPLE_LIVE);
        await waitFor(() => {
            expect(getStripShadow()?.querySelector(".live-dot")).not.toBeNull();
        });
        expect(getTierTexts()).toEqual([
            { label: "1080p", value: "1.8 GB/hour" },
            { label: "720p", value: "900 MB/hour" },
        ]);
    });

    test("ytd-video-preview handoff keeps timer and strip alive until real exit, while moving to channel name dismisses", async () => {
        const clock = createFakeClock();
        controller = createThumbnailHoverController({
            getSettings: async () => ({ ...DEFAULT_SETTINGS, includeAudio: false }),
            watchSettings: () => () => {},
            getMediaCache: async () => SAMPLE_VOD,
            now: clock.now,
            setTimer: clock.setTimer,
            clearTimer: clock.clearTimer,
        });

        const { img, channel } = createVideoCard("dQw4w9WgXcQ");
        const preview = document.createElement("ytd-video-preview");
        const previewInner = document.createElement("div");
        preview.append(previewInner);
        document.body.append(preview);

        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await clock.advance(400);

        // Handoff into YouTube's hover video preview overlay keeps the pending timer alive
        dispatchPointer("pointerout", img, {
            relatedTarget: previewInner,
            clientX: 200,
            clientY: 250,
        });
        await clock.advance(400);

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
        await clock.advance(HOVER_DELAY_MS);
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
        const clock = createFakeClock();
        controller = createThumbnailHoverController({
            getSettings: async () => ({ ...DEFAULT_SETTINGS, includeAudio: false }),
            watchSettings: () => () => {},
            getMediaCache: async () => SAMPLE_VOD,
            now: clock.now,
            setTimer: clock.setTimer,
            clearTimer: clock.clearTimer,
        });

        const { img } = createVideoCard("dQw4w9WgXcQ");

        const triggers: Array<() => void> = [
            () => window.dispatchEvent(new Event("scroll")),
            () => window.dispatchEvent(new Event("wheel")),
            () => window.dispatchEvent(new PointerEvent("pointerdown")),
            () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })),
            () => window.dispatchEvent(new Event("blur")),
            () => document.dispatchEvent(new Event("visibilitychange")),
            () => controller?.dismiss(),
        ];

        for (const trigger of triggers) {
            dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
            await clock.advance(HOVER_DELAY_MS);
            await waitFor(() => {
                expect(getStripShadow()).not.toBeNull();
            });

            // Non-Escape key does not dismiss
            window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
            expect(getStripShadow()).not.toBeNull();

            trigger();
            expect(getStripShadow()).toBeNull();
        }
    });

    test("shows muted note for restriction errors, reuses 5-minute negative cache, and bounds cache to 100 entries", async () => {
        const clock = createFakeClock();
        const fetchedIds: string[] = [];

        controller = createThumbnailHoverController({
            getSettings: async () => DEFAULT_SETTINGS,
            watchSettings: () => () => {},
            getMediaCache: async () => null,
            requestMediaEstimate: async (url) => {
                const id = new URL(url).searchParams.get("v") ?? "";
                fetchedIds.push(id);
                throw new MediaEstimateError("members_only", "Members only");
            },
            now: clock.now,
            setTimer: clock.setTimer,
            clearTimer: clock.clearTimer,
        });

        const firstCard = createVideoCard("vid00000000");
        dispatchPointer("pointerover", firstCard.img, { clientX: 200, clientY: 250 });
        await clock.advance(HOVER_DELAY_MS);

        await waitFor(() => {
            expect(getStripShadow()?.querySelector(".note")?.textContent).toBe(
                "Members-only content",
            );
        });
        expect(fetchedIds).toEqual(["vid00000000"]);

        // Re-hovering within 5 minutes reuses negative cache with 0 network calls
        controller.dismiss();
        dispatchPointer("pointerover", firstCard.img, { clientX: 200, clientY: 250 });
        await clock.advance(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(getStripShadow()?.querySelector(".note")?.textContent).toBe(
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
            await clock.advance(HOVER_DELAY_MS);
            await waitFor(() => {
                expect(fetchedIds).toHaveLength(i + 1);
            });
            nextCard.card.remove();
        }

        // First video was evicted so re-hovering triggers a fresh fetch
        controller.dismiss();
        dispatchPointer("pointerover", firstCard.img, { clientX: 200, clientY: 250 });
        await clock.advance(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(fetchedIds).toHaveLength(NEGATIVE_CACHE_MAX_ENTRIES + 2);
        });

        // After 5-minute TTL expires, re-hovering fetches again
        controller.dismiss();
        await clock.advance(NEGATIVE_CACHE_TTL_MS + 1);
        dispatchPointer("pointerover", firstCard.img, { clientX: 200, clientY: 250 });
        await clock.advance(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(fetchedIds).toHaveLength(NEGATIVE_CACHE_MAX_ENTRIES + 3);
        });
    });

    test("hides silently on network_error without negative-caching", async () => {
        const clock = createFakeClock();
        let fetchCount = 0;

        controller = createThumbnailHoverController({
            getSettings: async () => DEFAULT_SETTINGS,
            watchSettings: () => () => {},
            getMediaCache: async () => null,
            requestMediaEstimate: async () => {
                fetchCount++;
                throw new MediaEstimateError("network_error", "Failed to fetch");
            },
            now: clock.now,
            setTimer: clock.setTimer,
            clearTimer: clock.clearTimer,
        });

        const { img } = createVideoCard("dQw4w9WgXcQ");
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await clock.advance(HOVER_DELAY_MS);

        await waitFor(() => {
            expect(fetchCount).toBe(1);
            expect(getStripShadow()).toBeNull();
        });

        // Second hover tries again because network_error is not negative-cached
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await clock.advance(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(fetchCount).toBe(2);
            expect(getStripShadow()).toBeNull();
        });
    });

    test("rate_limited shows paused note and pauses fresh fetches for 5 minutes while cached videos still work", async () => {
        const clock = createFakeClock();
        const fetchedUrls: string[] = [];

        controller = createThumbnailHoverController({
            getSettings: async () => ({ ...DEFAULT_SETTINGS, includeAudio: false }),
            watchSettings: () => () => {},
            getMediaCache: async (_platform, id) => (id === "cached12345" ? SAMPLE_VOD : null),
            requestMediaEstimate: async (url) => {
                fetchedUrls.push(url);
                if (fetchedUrls.length === 1) {
                    throw new MediaEstimateError("rate_limited", "HTTP 429");
                }
                return SAMPLE_VOD;
            },
            now: clock.now,
            setTimer: clock.setTimer,
            clearTimer: clock.clearTimer,
        });

        const uncached1 = createVideoCard("uncached001");
        const uncached2 = createVideoCard("uncached002");
        const cachedCard = createVideoCard("cached12345");

        // First uncached hover hits 429 -> shows rate-limited note and starts cooldown
        dispatchPointer("pointerover", uncached1.img, { clientX: 200, clientY: 250 });
        await clock.advance(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(fetchedUrls).toHaveLength(1);
            expect(getStripShadow()?.querySelector(".note")?.textContent).toBe("Too many requests");
        });

        // Another uncached hover during cooldown shows the paused note without fetching
        dispatchPointer("pointerover", uncached2.img, { clientX: 200, clientY: 250 });
        await clock.advance(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(getStripShadow()?.querySelector(".note")?.textContent).toBe("Too many requests");
        });
        expect(fetchedUrls).toHaveLength(1);

        // Cached video still renders during cooldown with zero network calls
        dispatchPointer("pointerover", cachedCard.img, { clientX: 200, clientY: 250 });
        await clock.advance(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(getTierTexts()).toHaveLength(4);
        });
        expect(fetchedUrls).toHaveLength(1);

        // After 5-minute cooldown expires, fresh fetches resume
        controller.dismiss();
        await clock.advance(RATE_LIMIT_COOLDOWN_MS + 1);
        dispatchPointer("pointerover", uncached2.img, { clientX: 200, clientY: 250 });
        await clock.advance(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(fetchedUrls).toHaveLength(2);
            expect(getTierTexts()).toHaveLength(4);
        });
    });

    test("watchSettings disabling hoverPreviewEnabled immediately hides strip and blocks future hovers", async () => {
        const clock = createFakeClock();
        let onSettingsChange: ((settings: SettingsMap) => void) | undefined;

        controller = createThumbnailHoverController({
            getSettings: async () => ({ ...DEFAULT_SETTINGS, includeAudio: false }),
            watchSettings: (cb) => {
                onSettingsChange = cb;
                return () => {};
            },
            getMediaCache: async () => SAMPLE_VOD,
            now: clock.now,
            setTimer: clock.setTimer,
            clearTimer: clock.clearTimer,
        });

        const { img } = createVideoCard("dQw4w9WgXcQ");
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await clock.advance(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(getStripShadow()).not.toBeNull();
        });

        // Toggling off immediately hides the strip
        onSettingsChange?.({ ...DEFAULT_SETTINGS, hoverPreviewEnabled: false });
        expect(getStripShadow()).toBeNull();

        // Future hovers are ignored while disabled
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await clock.advance(HOVER_DELAY_MS);
        expect(getStripShadow()).toBeNull();

        // Toggling back on restores hover preview
        onSettingsChange?.({ ...DEFAULT_SETTINGS, hoverPreviewEnabled: true, includeAudio: false });
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await clock.advance(HOVER_DELAY_MS);
        await waitFor(() => {
            expect(getStripShadow()).not.toBeNull();
        });
    });

    test("dismisses on exact right/bottom boundary exit and when moving into an external overlapping element", async () => {
        const clock = createFakeClock();
        let fetchCount = 0;

        controller = createThumbnailHoverController({
            getSettings: async () => ({ ...DEFAULT_SETTINGS, includeAudio: false }),
            watchSettings: () => () => {},
            getMediaCache: async () => null,
            requestMediaEstimate: async () => {
                fetchCount++;
                return SAMPLE_VOD;
            },
            now: clock.now,
            setTimer: clock.setTimer,
            clearTimer: clock.clearTimer,
        });

        const { card, thumb, img } = createVideoCard("dQw4w9WgXcQ", 200);
        const overlayBtn = document.createElement("div");
        thumb.append(overlayBtn);
        const masthead = document.createElement("header");
        document.body.append(masthead);

        // Exiting at exact right edge (100 + 320 = 420) before 800ms cancels the timer
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await clock.advance(200);
        dispatchPointer("pointerout", img, {
            relatedTarget: card,
            clientX: 420,
            clientY: 250,
        });
        await clock.advance(HOVER_DELAY_MS);
        expect(fetchCount).toBe(0);
        expect(getStripShadow()).toBeNull();

        // Hover to visible, moving into an internal card overlay inside thumb bounds stays alive
        dispatchPointer("pointerover", img, { clientX: 200, clientY: 250 });
        await clock.advance(HOVER_DELAY_MS);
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
        const clock = createFakeClock();
        const anchoredRects: DOMRect[] = [];

        controller = createThumbnailHoverController({
            getSettings: async () => ({ ...DEFAULT_SETTINGS, includeAudio: false }),
            watchSettings: () => () => {},
            getMediaCache: async () => SAMPLE_VOD,
            renderStrip: (_view, anchorRect) => {
                anchoredRects.push(anchorRect);
            },
            now: clock.now,
            setTimer: clock.setTimer,
            clearTimer: clock.clearTimer,
        });

        // Case 1: hidden 0x0 thumbEl falls back to visible titleEl
        const hiddenThumbCard = createVideoCard("hidden00001");
        mockRect(hiddenThumbCard.thumb, { left: 0, top: 0, width: 0, height: 0 });
        mockRect(hiddenThumbCard.title, { left: 500, top: 460, width: 220, height: 20 });
        dispatchPointer("pointerover", hiddenThumbCard.title, { clientX: 520, clientY: 470 });
        await clock.advance(HOVER_DELAY_MS);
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
        await clock.advance(HOVER_DELAY_MS);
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
        await clock.advance(HOVER_DELAY_MS);
        await Promise.resolve();
        expect(anchoredRects).toHaveLength(2);
    });
});
