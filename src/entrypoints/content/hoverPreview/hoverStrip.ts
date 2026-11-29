import { getLanguage } from "@/i18n/language";
import { t } from "@/i18n/t";

import hoverStripCss from "@styles/hoverStrip.css?inline";

export type HoverStripTier = {
    label: string;
    value: string;
};

export type HoverStripView =
    | { kind: "loading" }
    | { kind: "ready"; isLive: boolean; tiers: readonly HoverStripTier[] }
    | { kind: "note"; text: string };

const HOST_ID = "TubeSize-Hover-Host";
const STRIP_GAP_PX = 6;
const VIEWPORT_MARGIN_PX = 8;
export const YOUTUBE_HEADER_CLEARANCE_PX = 64;
const DEFAULT_STRIP_WIDTH_PX = 240;
const DEFAULT_STRIP_HEIGHT_PX = 32;
const DEFAULT_VIEWPORT_WIDTH_PX = 1280;
const DEFAULT_VIEWPORT_HEIGHT_PX = 720;

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

export function computeHoverStripPosition(
    anchorRect: Pick<DOMRect, "top" | "bottom" | "left" | "width">,
    stripSize: { width: number; height: number },
    viewport: { width: number; height: number },
): { top: number; left: number; placement: "above" | "below" } {
    const aboveTop = anchorRect.top - stripSize.height - STRIP_GAP_PX;
    const belowTop = anchorRect.bottom + STRIP_GAP_PX;
    const maxTop = Math.max(
        VIEWPORT_MARGIN_PX,
        viewport.height - stripSize.height - VIEWPORT_MARGIN_PX,
    );
    const minTop = Math.min(YOUTUBE_HEADER_CLEARANCE_PX, maxTop);
    const maxLeft = Math.max(
        VIEWPORT_MARGIN_PX,
        viewport.width - stripSize.width - VIEWPORT_MARGIN_PX,
    );

    const aboveOverflow = YOUTUBE_HEADER_CLEARANCE_PX - aboveTop;
    const belowOverflow = belowTop + stripSize.height - (viewport.height - VIEWPORT_MARGIN_PX);
    const placeBelow =
        aboveTop < YOUTUBE_HEADER_CLEARANCE_PX &&
        (belowOverflow <= 0 || belowOverflow < aboveOverflow);

    const placement: "above" | "below" = placeBelow ? "below" : "above";
    const rawTop = placeBelow ? belowTop : aboveTop;
    const rawLeft = anchorRect.left + (anchorRect.width - stripSize.width) / 2;

    return {
        top: clamp(rawTop, minTop, maxTop),
        left: clamp(rawLeft, VIEWPORT_MARGIN_PX, maxLeft),
        placement,
    };
}

function createStripElement(view: HoverStripView): HTMLDivElement {
    const language = getLanguage();
    const strip = document.createElement("div");
    strip.className = "strip";
    strip.lang = language;
    strip.dir = language === "ar" ? "rtl" : "ltr";
    strip.setAttribute("role", "status");

    if (view.kind === "loading") {
        const spinner = document.createElement("span");
        spinner.className = "spinner";
        spinner.setAttribute("aria-hidden", "true");

        const label = document.createElement("span");
        label.className = "loading-text";
        label.textContent = t("hoverPreview_estimating");

        strip.append(spinner, label);
        return strip;
    }

    if (view.kind === "note") {
        const note = document.createElement("span");
        note.className = "note";
        note.textContent = view.text;
        strip.append(note);
        return strip;
    }

    if (view.isLive) {
        const liveDot = document.createElement("span");
        liveDot.className = "live-dot";
        liveDot.setAttribute("aria-hidden", "true");
        strip.append(liveDot);
    }

    for (const tier of view.tiers) {
        const item = document.createElement("span");
        item.className = "tier";

        const label = document.createElement("span");
        label.className = "tier-label";
        label.textContent = tier.label;

        const value = document.createElement("span");
        value.className = "tier-value";
        value.dir = "ltr";
        value.textContent = tier.value;

        item.append(label, value);
        strip.append(item);
    }

    return strip;
}

export function renderHoverStrip(view: HoverStripView, anchorRect: DOMRect): void {
    if (!document.body) return;

    let host = document.querySelector<HTMLDivElement>(`#${HOST_ID}`);
    if (!host) {
        host = document.createElement("div");
        host.id = HOST_ID;
        host.style.position = "fixed";
        host.style.pointerEvents = "none";
        host.style.zIndex = "2147483647";
        document.body.append(host);
    }

    const shadowRoot = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    let style = shadowRoot.querySelector("style");
    if (!style) {
        style = document.createElement("style");
        style.textContent = hoverStripCss;
    }

    const strip = createStripElement(view);
    shadowRoot.replaceChildren(style, strip);

    const measured = strip.getBoundingClientRect();
    const stripSize = {
        width: measured.width > 0 ? measured.width : DEFAULT_STRIP_WIDTH_PX,
        height: measured.height > 0 ? measured.height : DEFAULT_STRIP_HEIGHT_PX,
    };
    const clientWidth = document.documentElement.clientWidth;
    const clientHeight = document.documentElement.clientHeight;
    const viewport = {
        width:
            clientWidth > 0
                ? clientWidth
                : window.innerWidth > 0
                  ? window.innerWidth
                  : DEFAULT_VIEWPORT_WIDTH_PX,
        height:
            clientHeight > 0
                ? clientHeight
                : window.innerHeight > 0
                  ? window.innerHeight
                  : DEFAULT_VIEWPORT_HEIGHT_PX,
    };

    const position = computeHoverStripPosition(anchorRect, stripSize, viewport);
    host.style.left = `${position.left}px`;
    host.style.top = `${position.top}px`;
    strip.dataset.placement = position.placement;
}

export function unmountHoverStrip(): void {
    document.querySelector(`#${HOST_ID}`)?.remove();
}
