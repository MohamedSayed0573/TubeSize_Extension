import { afterEach, beforeEach, jest } from "bun:test";

import type {
    LiveMediaEstimate,
    MediaEstimate,
    VodMediaEstimate,
} from "@app-types/platforms.types";
import type { EstimateMediaMessage } from "@app-types/types";
import { fireEvent } from "@testing-library/dom";

import {
    createThumbnailHoverController,
    type ThumbnailHoverController,
} from "@/entrypoints/content/hoverPreview";
import { unmountHoverStrip } from "@/entrypoints/content/hoverPreview/hoverStrip";
import { setLanguage } from "@/i18n/language";
import { type BackgroundResponse, onBackgroundMessage } from "@/messaging";

export function mockRect(
    el: Element,
    rect: { left: number; top: number; width: number; height: number },
) {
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

export function createVideoCard(mediaId: string, offsetY = 200) {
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

export function dispatchPointer(
    type: "pointerover" | "pointerout",
    target: Element,
    options: { relatedTarget?: EventTarget | null; clientX?: number; clientY?: number } = {},
) {
    const init = {
        relatedTarget: options.relatedTarget ?? null,
        clientX: options.clientX ?? 0,
        clientY: options.clientY ?? 0,
    };
    if (type === "pointerover") {
        fireEvent.pointerOver(target, init);
    } else {
        fireEvent.pointerOut(target, init);
    }
}

export const SAMPLE_VOD: VodMediaEstimate = {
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

export const SAMPLE_LIVE: LiveMediaEstimate = {
    platform: "youtube",
    contentType: "live",
    title: "Live Stream",
    channelName: "Live Creator",
    formats: [
        { kind: "live", formatId: 303, resolution: 1080, sizePerSecondBytes: 500_000 },
        { kind: "live", formatId: 302, resolution: 720, sizePerSecondBytes: 250_000 },
    ],
};

export function getStripShadow(): ShadowRoot | null {
    return document.querySelector("#TubeSize-Hover-Host")?.shadowRoot ?? null;
}

export function getTierTexts(): Array<{ label: string; value: string }> {
    const tiers = [...(getStripShadow()?.querySelectorAll(".tier") ?? [])];
    return tiers.map((tier) => ({
        label: tier.querySelector(".tier-label")?.textContent ?? "",
        value: tier.querySelector(".tier-value")?.textContent ?? "",
    }));
}

export function setupThumbnailHoverHarness() {
    let controller: ThumbnailHoverController | undefined;
    const cleanups: Array<() => void> = [];

    beforeEach(async () => {
        jest.useFakeTimers();
        await setLanguage("en");
    });

    afterEach(() => {
        controller?.dispose();
        controller = undefined;
        while (cleanups.length > 0) {
            cleanups.pop()?.();
        }
        unmountHoverStrip();
    });

    function mountController(): ThumbnailHoverController {
        controller?.dispose();
        controller = createThumbnailHoverController();
        return controller;
    }

    function stubEstimateMedia(
        handler: (
            data: EstimateMediaMessage,
        ) => BackgroundResponse<MediaEstimate> | Promise<BackgroundResponse<MediaEstimate>>,
    ) {
        cleanups.push(onBackgroundMessage("estimateMedia", ({ data }) => handler(data)));
    }

    return { mountController, stubEstimateMedia };
}
