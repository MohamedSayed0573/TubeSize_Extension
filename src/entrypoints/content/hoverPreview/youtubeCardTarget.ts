import { buildPlatformVideoUrl, parsePlatformUrl } from "@shared/domain/platformUrl";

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

const THUMBNAIL_SELECTORS = [
    "ytd-thumbnail",
    "yt-thumbnail-view-model",
    "a#thumbnail",
    "a.yt-lockup-view-model__content-image",
] as const;

const TITLE_SELECTOR = [
    "a#video-title-link",
    "a#video-title",
    "a.yt-lockup-metadata-view-model__title",
    "a.yt-lockup-metadata-view-model-wiz__title",
].join(", ");

const NON_TITLE_CONTAINER_SELECTOR = [
    "#description-text",
    ".metadata-snippet-container",
    "ytd-expandable-metadata-renderer",
    "ytd-macro-markers-list-item-renderer",
].join(", ");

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

function thumbnailMatchesMediaId(thumbEl: Element, mediaId: string): boolean {
    const outerAnchor = thumbEl.closest("a[href]");
    if (outerAnchor) {
        return parseYoutubeAnchorMediaId(outerAnchor) === mediaId;
    }

    for (const innerAnchor of thumbEl.querySelectorAll("a[href]")) {
        if (parseYoutubeAnchorMediaId(innerAnchor) === mediaId) return true;
    }

    return false;
}

function findThumbnailElement(cardEl: Element, mediaId: string): Element | null {
    for (const selector of THUMBNAIL_SELECTORS) {
        for (const candidate of cardEl.querySelectorAll(selector)) {
            if (thumbnailMatchesMediaId(candidate, mediaId)) return candidate;
        }
    }

    for (const link of cardEl.querySelectorAll("a[href]")) {
        if (!link.querySelector("img")) continue;
        if (parseYoutubeAnchorMediaId(link) === mediaId) return link;
    }

    return null;
}

function findDirectTitleElement(cardEl: Element, mediaId: string): Element | null {
    for (const candidate of cardEl.querySelectorAll(TITLE_SELECTOR)) {
        if (parseYoutubeAnchorMediaId(candidate) === mediaId) return candidate;
    }
    return null;
}

function isPointInRect(rect: DOMRect, clientX: number, clientY: number): boolean {
    if (rect.width <= 0 || rect.height <= 0) return false;
    return (
        clientX >= rect.left && clientX < rect.right && clientY >= rect.top && clientY < rect.bottom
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

    const isThumbAnchor = thumbEl.contains(anchor) || anchor.contains(thumbEl);
    const directTitle = findDirectTitleElement(cardEl, mediaId);

    let titleEl: Element | null;
    if (isThumbAnchor) {
        titleEl = directTitle;
    } else if (directTitle) {
        if (anchor !== directTitle) return null;
        titleEl = directTitle;
    } else {
        if (cardEl.querySelector(TITLE_SELECTOR) || anchor.closest(NON_TITLE_CONTAINER_SELECTOR)) {
            return null;
        }
        titleEl = anchor;
    }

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

function hasVisibleRect(rect: DOMRect): boolean {
    return rect.width > 0 && rect.height > 0;
}

export function getCardAnchorRect(
    target: YoutubeCardTarget,
    headerClearancePx: number,
): DOMRect | null {
    if (target.thumbEl.isConnected) {
        const thumbRect = target.thumbEl.getBoundingClientRect();
        if (hasVisibleRect(thumbRect)) {
            if (thumbRect.bottom <= headerClearancePx && target.titleEl?.isConnected) {
                const titleRect = target.titleEl.getBoundingClientRect();
                if (hasVisibleRect(titleRect) && titleRect.bottom > headerClearancePx) {
                    return titleRect;
                }
            }
            return thumbRect;
        }
    }

    if (target.titleEl?.isConnected) {
        const titleRect = target.titleEl.getBoundingClientRect();
        if (hasVisibleRect(titleRect)) return titleRect;
    }

    return null;
}
