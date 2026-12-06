import van from "vanjs-core";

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
const { div, span, style } = van.tags;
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
    const stripProps = {
        class: "strip",
        lang: language,
        dir: language === "ar" ? "rtl" : "ltr",
        role: "status",
    };

    if (view.kind === "loading") {
        return div(
            stripProps,
            span({ class: "spinner", "aria-hidden": "true" }),
            span({ class: "loading-text" }, t("hoverPreview_estimating")),
        );
    }

    if (view.kind === "note") {
        return div(stripProps, span({ class: "note" }, view.text));
    }

    return div(
        stripProps,
        view.isLive ? span({ class: "live-dot", "aria-hidden": "true" }) : null,
        view.tiers.map((tier) =>
            span(
                { class: "tier" },
                span({ class: "tier-label" }, tier.label),
                span({ class: "tier-value", dir: "ltr" }, tier.value),
            ),
        ),
    );
}

export function renderHoverStrip(view: HoverStripView, anchorRect: DOMRect): void {
    if (!document.body) return;

    let host = document.querySelector<HTMLDivElement>(`#${HOST_ID}`);
    if (!host) {
        host = div({
            id: HOST_ID,
            style: "position:fixed;pointer-events:none;z-index:2147483647",
        });
        document.body.append(host);
    }

    const shadowRoot = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    const styleEl = shadowRoot.querySelector("style") ?? style(hoverStripCss);

    const strip = createStripElement(view);
    shadowRoot.replaceChildren(styleEl, strip);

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
