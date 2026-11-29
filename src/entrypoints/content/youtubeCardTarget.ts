import { buildPlatformVideoUrl, parsePlatformUrl } from "@lib/platformUrl";

export type YoutubeCardTarget = {
    mediaId: string;
    url: string;
    cardEl: Element;
    thumbEl: Element;
    titleEl: Element | null;
};

const SHORTS_CONTAINER_SELECTOR = [
    "ytd-reel-item-renderer",
    "ytd-reel-shelf-renderer",
    "ytm-shorts-lockup-view-model",
    "ytm-shorts-lockup-view-model-v2",
    "ytd-rich-shelf-renderer[is-shorts]",
].join(", ");

const CARD_CONTAINER_SELECTOR = [
    "ytd-rich-item-renderer",
    "ytd-video-renderer",
    "ytd-compact-video-renderer",
    "ytd-grid-video-renderer",
    "yt-lockup-view-model",
].join(", ");

const PREVIEW_OVERLAY_SELECTOR = "ytd-video-preview";

function toElement(node: EventTarget | null): Element | null {
    if (node instanceof Element) return node;
    if (node instanceof Node) return node.parentElement;
    return null;
}

function parseYoutubeAnchorMediaId(anchor: Element): string | null {
    const href = anchor.getAttribute("href");
    if (!href) return null;

    let resolved: URL;
    try {
        resolved = new URL(href, location.href);
    } catch {
        return null;
    }

    if (resolved.searchParams.has("list")) return null;

    const parsed = parsePlatformUrl(resolved.href);
    if (parsed?.kind !== "media" || parsed.platform !== "youtube" || parsed.isShorts) {
        return null;
    }

    return parsed.mediaId;
}

function findThumbnailElement(cardEl: Element, mediaId: string): Element | null {
    const direct =
        cardEl.querySelector("ytd-thumbnail") ??
        cardEl.querySelector("yt-thumbnail-view-model") ??
        cardEl.querySelector("a#thumbnail") ??
        cardEl.querySelector("a.yt-lockup-view-model__content-image");
    if (direct) return direct;

    for (const link of cardEl.querySelectorAll("a[href]")) {
        if (!link.querySelector("img")) continue;
        if (parseYoutubeAnchorMediaId(link) === mediaId) return link;
    }

    return null;
}

function findTitleElement(cardEl: Element, thumbEl: Element, anchor: Element): Element | null {
    const direct =
        cardEl.querySelector("a#video-title-link") ??
        cardEl.querySelector("a#video-title") ??
        cardEl.querySelector("a.yt-lockup-metadata-view-model__title") ??
        cardEl.querySelector("a.yt-lockup-metadata-view-model-wiz__title");
    if (direct) return direct;

    return thumbEl.contains(anchor) ? null : anchor;
}

function isPointInRect(rect: DOMRect, clientX: number, clientY: number): boolean {
    if (rect.width <= 0 || rect.height <= 0) return false;
    return (
        clientX >= rect.left &&
        clientX <= rect.right &&
        clientY >= rect.top &&
        clientY <= rect.bottom
    );
}

export function resolveYoutubeCardTarget(node: EventTarget | null): YoutubeCardTarget | null {
    const el = toElement(node);
    if (!el) return null;
    if (el.closest(SHORTS_CONTAINER_SELECTOR)) return null;

    const anchor = el.closest("a[href]");
    if (!anchor) return null;

    const mediaId = parseYoutubeAnchorMediaId(anchor);
    if (!mediaId) return null;

    const cardEl = anchor.closest(CARD_CONTAINER_SELECTOR);
    if (!cardEl) return null;

    const thumbEl = findThumbnailElement(cardEl, mediaId);
    if (!thumbEl) return null;

    const titleEl = findTitleElement(cardEl, thumbEl, anchor);

    return {
        mediaId,
        url: buildPlatformVideoUrl("youtube", mediaId),
        cardEl,
        thumbEl,
        titleEl,
    };
}

export function isPointerInsideCardHoverZone(
    target: YoutubeCardTarget,
    clientX: number,
    clientY: number,
): boolean {
    if (isPointInRect(target.thumbEl.getBoundingClientRect(), clientX, clientY)) {
        return true;
    }

    return target.titleEl
        ? isPointInRect(target.titleEl.getBoundingClientRect(), clientX, clientY)
        : false;
}

export function isYoutubePreviewOverlay(node: EventTarget | null): boolean {
    const el = toElement(node);
    return el !== null && el.closest(PREVIEW_OVERLAY_SELECTOR) !== null;
}
