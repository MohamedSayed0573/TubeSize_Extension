import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { within } from "@testing-library/dom";

import {
    computeHoverStripPosition,
    renderHoverStrip,
    unmountHoverStrip,
} from "@/entrypoints/content/hoverPreview/hoverStrip";
import { setLanguage } from "@/i18n/language";

function makeAnchorRect(rect: {
    left: number;
    top: number;
    width: number;
    height: number;
}): DOMRect {
    return {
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
}

function getHoverHost(): HTMLDivElement | null {
    return document.querySelector<HTMLDivElement>("#TubeSize-Hover-Host");
}

function getHoverStrip(): HTMLElement {
    const strip = getHoverHost()?.shadowRoot?.querySelector<HTMLElement>(".strip");
    if (!strip) throw new Error("Expected hover strip element inside shadowRoot");
    return strip;
}

beforeEach(async () => {
    await setLanguage("en");
});

afterEach(async () => {
    unmountHoverStrip();
    await setLanguage("en");
});

describe("computeHoverStripPosition", () => {
    const stripSize = { width: 240, height: 32 };
    const viewport = { width: 1280, height: 720 };

    test("places the strip 6px above and horizontally centered on the anchor by default", () => {
        const pos = computeHoverStripPosition(
            { top: 200, bottom: 380, left: 400, width: 320 },
            stripSize,
            viewport,
        );

        expect(pos).toEqual({
            top: 162,
            left: 440,
            placement: "above",
        });
    });

    test("flips 6px below the anchor when placing above would intrude into the 64px YouTube header", () => {
        const pos = computeHoverStripPosition(
            { top: 70, bottom: 250, left: 300, width: 320 },
            stripSize,
            viewport,
        );

        expect(pos).toEqual({
            top: 256,
            left: 340,
            placement: "below",
        });
    });

    test("clamps left and right edges inside the 8px viewport margin", () => {
        const nearLeft = computeHoverStripPosition(
            { top: 200, bottom: 380, left: 0, width: 100 },
            stripSize,
            viewport,
        );
        expect(nearLeft.left).toBe(8);

        const nearRight = computeHoverStripPosition(
            { top: 200, bottom: 380, left: 1150, width: 120 },
            stripSize,
            viewport,
        );
        expect(nearRight.left).toBe(1280 - 240 - 8);
    });

    test("keeps flipped placement below the 64px YouTube header when anchor is scrolled behind the masthead", () => {
        const pos = computeHoverStripPosition(
            { top: -170, bottom: 10, left: 400, width: 320 },
            stripSize,
            viewport,
        );

        expect(pos).toEqual({
            top: 64,
            left: 440,
            placement: "below",
        });
    });
});

describe("renderHoverStrip and unmountHoverStrip", () => {
    test("renders loading, ready (VOD and Live), and note states inside an open Shadow DOM and reuses the host and style node", () => {
        const anchorRect = makeAnchorRect({ left: 300, top: 220, width: 320, height: 180 });

        renderHoverStrip({ kind: "loading" }, anchorRect);
        const host = getHoverHost();
        expect(host).toBeInTheDocument();
        expect(host).toHaveStyle({
            position: "fixed",
            pointerEvents: "none",
            zIndex: "2147483647",
        });
        expect(host?.style.left).toMatch(/^\d+(\.\d+)?px$/);
        expect(host?.style.top).toMatch(/^\d+(\.\d+)?px$/);

        const shadowRoot = host?.shadowRoot;
        expect(shadowRoot).not.toBeNull();
        const initialStyle = shadowRoot?.querySelector("style");
        expect(initialStyle?.textContent).toContain("#38bdf8");
        expect(initialStyle?.textContent).not.toContain("#ff4b2b");
        expect(shadowRoot?.querySelector(".spinner")).toBeInTheDocument();
        expect(within(getHoverStrip()).getByText(/Estimating/)).toBeInTheDocument();

        renderHoverStrip(
            {
                kind: "ready",
                isLive: false,
                tiers: [
                    { label: "1080p", value: "180 MB" },
                    { label: "720p", value: "90 MB" },
                ],
            },
            anchorRect,
        );
        expect(getHoverHost()).toBe(host);
        expect(shadowRoot?.querySelectorAll("style")).toHaveLength(1);
        expect(shadowRoot?.querySelector("style")).toBe(initialStyle);
        expect(shadowRoot?.querySelector(".live-dot")).not.toBeInTheDocument();

        const vodStrip = within(getHoverStrip());
        expect(vodStrip.getByText("1080p")).toBeInTheDocument();
        expect(vodStrip.getByText("180 MB")).toHaveAttribute("dir", "ltr");
        expect(vodStrip.getByText("720p")).toBeInTheDocument();
        expect(vodStrip.getByText("90 MB")).toBeInTheDocument();

        renderHoverStrip(
            {
                kind: "ready",
                isLive: true,
                tiers: [{ label: "1080p", value: "1.8 GB/hour" }],
            },
            anchorRect,
        );
        expect(shadowRoot?.querySelector(".live-dot")).toBeInTheDocument();
        expect(within(getHoverStrip()).getByText("1.8 GB/hour")).toBeInTheDocument();

        renderHoverStrip({ kind: "note", text: "Members-only content" }, anchorRect);
        const noteStrip = within(getHoverStrip());
        expect(noteStrip.getByText("Members-only content")).toBeInTheDocument();
        expect(noteStrip.queryByText("1080p")).not.toBeInTheDocument();

        unmountHoverStrip();
        expect(getHoverHost()).not.toBeInTheDocument();
    });

    test("applies RTL direction for Arabic while keeping numeric tier values LTR", async () => {
        await setLanguage("ar");

        renderHoverStrip(
            {
                kind: "ready",
                isLive: false,
                tiers: [{ label: "1080p", value: "180 MB" }],
            },
            makeAnchorRect({ left: 300, top: 220, width: 320, height: 180 }),
        );

        const strip = getHoverStrip();
        expect(strip).toHaveAttribute("lang", "ar");
        expect(strip).toHaveAttribute("dir", "rtl");
        expect(within(strip).getByText("180 MB")).toHaveAttribute("dir", "ltr");
    });

    test("clamps horizontal position using documentElement.clientWidth to clear the vertical scrollbar", () => {
        const originalClientWidth = Object.getOwnPropertyDescriptor(
            document.documentElement,
            "clientWidth",
        );
        const originalInnerWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");

        Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
        Object.defineProperty(document.documentElement, "clientWidth", {
            value: 1265,
            configurable: true,
        });

        try {
            renderHoverStrip(
                {
                    kind: "ready",
                    isLive: false,
                    tiers: [{ label: "1080p", value: "180 MB" }],
                },
                makeAnchorRect({ left: 1120, top: 220, width: 140, height: 80 }),
            );

            // Default fallback strip width in Happy DOM is 240px -> maxLeft = 1265 - 240 - 8 = 1017
            expect(getHoverHost()).toHaveStyle({ left: "1017px" });
        } finally {
            if (originalClientWidth) {
                Object.defineProperty(document.documentElement, "clientWidth", originalClientWidth);
            } else {
                Reflect.deleteProperty(document.documentElement, "clientWidth");
            }
            if (originalInnerWidth) {
                Object.defineProperty(window, "innerWidth", originalInnerWidth);
            }
        }
    });
});
