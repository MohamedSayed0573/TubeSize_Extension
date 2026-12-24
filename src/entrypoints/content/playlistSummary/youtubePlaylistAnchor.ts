const ANCHOR_SEL =
    "yt-page-header-view-model yt-flexible-actions-view-model, ytd-playlist-header-renderer .play-menu";

const isVisible = (e: Element) =>
    e.isConnected &&
    !e.closest("[hidden]") &&
    e.getBoundingClientRect().width > 0 &&
    getComputedStyle(e).visibility !== "hidden";

/**
 * YouTube changes the URL before it swaps pages, and channel pages use the same
 * header elements, so only a playlist page that is showing can hold the anchor.
 */
export function findPlaylistAnchor(doc: Document = document): Element | null {
    const browses = [...doc.querySelectorAll("ytd-browse[page-subtype='playlist']")];
    const browse = browses.find(isVisible) ?? browses.find((b) => !b.closest("[hidden]"));
    if (!browse) return null;
    const all = [...browse.querySelectorAll(ANCHOR_SEL)];
    const shown = all.filter((c) => !c.closest("[hidden]"));
    return (
        all.find(isVisible) ??
        shown.find((c) => !c.classList.contains("small-screen-form")) ??
        shown[0] ??
        null
    );
}
