type ScannedIframe = {
    url: string;
    title?: string;
    order?: number;
};

export type ScannedVideo = {
    currentSrc?: string;
    sources: Array<{ url: string; type?: string }>;
    durationSeconds?: number;
    videoWidth?: number;
    videoHeight?: number;
    isPlaying: boolean;
    title?: string;
    order?: number;
};

type FrameDomScan = {
    frameUrl: string;
    pageTitle?: string;
    /** Page metadata describing the active media, used when the video has no own title. */
    metadataTitle?: string;
    iframes: ScannedIframe[];
    videos: ScannedVideo[];
};

export type FrameScanResult = FrameDomScan & { frameId: number };

// Serialized by chrome.scripting into every frame: it must not reference
// anything outside its own body.
export function scanFrameDom(): FrameDomScan {
    const MAX_SHADOW_DEPTH = 4;
    const MAX_TITLE_LENGTH = 200;
    const frameHref = window.location.href;
    const resolveBaseHref = document.baseURI || frameHref;
    const iframes: ScannedIframe[] = [];
    const videos: ScannedVideo[] = [];
    let nextOrder = 0;

    const cleanTitle = (value: string | null | undefined) => {
        const text = value?.replaceAll(/\s+/g, " ").trim();
        return text ? text.slice(0, MAX_TITLE_LENGTH) : undefined;
    };

    const metaTitle = (key: string) =>
        cleanTitle(
            document
                .querySelector(`meta[property="${key}"], meta[name="${key}"]`)
                ?.getAttribute("content"),
        );

    // `og:description` usually carries the clean caption. `og:title` is a last
    // resort because some sites prefix it with view and reaction counts.
    const metadataTitle =
        metaTitle("og:description") ??
        metaTitle("description") ??
        metaTitle("og:title") ??
        metaTitle("twitter:title");

    const toAbsoluteUrl = (value: string | null | undefined) => {
        if (!value) return undefined;
        try {
            const url = new URL(value, resolveBaseHref);
            return url.protocol === "http:" || url.protocol === "https:" || url.protocol === "blob:"
                ? url.href
                : undefined;
        } catch {
            return undefined;
        }
    };

    const nearbyHeading = (element: Element) => {
        const container = element.closest("figure, article, section");
        return cleanTitle(container?.querySelector("figcaption, h1, h2, h3")?.textContent);
    };

    const collect = (root: Document | ShadowRoot, depth: number) => {
        for (const element of root.querySelectorAll("*")) {
            if (element instanceof HTMLIFrameElement) {
                const url = toAbsoluteUrl(
                    element.getAttribute("src") || element.getAttribute("data-src"),
                );
                if (url && !url.startsWith("blob:")) {
                    iframes.push({
                        url,
                        title: cleanTitle(element.title),
                        order: nextOrder++,
                    });
                }
            } else if (element instanceof HTMLVideoElement) {
                const sources: Array<{ url: string; type?: string }> = [];
                const src = toAbsoluteUrl(element.getAttribute("src"));
                if (src) sources.push({ url: src });
                for (const source of element.querySelectorAll("source")) {
                    const url = toAbsoluteUrl(source.getAttribute("src"));
                    if (url) sources.push({ url, type: source.type || undefined });
                }
                const duration = element.duration;
                videos.push({
                    currentSrc: toAbsoluteUrl(element.currentSrc),
                    sources,
                    durationSeconds:
                        Number.isFinite(duration) && duration > 0 ? duration : undefined,
                    videoWidth: element.videoWidth || undefined,
                    videoHeight: element.videoHeight || undefined,
                    isPlaying: !element.paused && !element.ended && element.readyState > 2,
                    title:
                        cleanTitle(element.title) ||
                        cleanTitle(element.getAttribute("aria-label")) ||
                        nearbyHeading(element),
                    order: nextOrder++,
                });
            }

            if (depth >= MAX_SHADOW_DEPTH) continue;
            let shadowRoot: ShadowRoot | null = element.shadowRoot;
            if (!shadowRoot && element instanceof HTMLElement) {
                try {
                    if (
                        typeof chrome !== "undefined" &&
                        typeof chrome.dom?.openOrClosedShadowRoot === "function"
                    ) {
                        shadowRoot = chrome.dom.openOrClosedShadowRoot(element);
                    }
                } catch {
                    // Ignore environments without chrome.dom.
                }
            }
            if (!shadowRoot && "openOrClosedShadowRoot" in element) {
                const candidate = element.openOrClosedShadowRoot;
                if (candidate instanceof ShadowRoot) shadowRoot = candidate;
            }
            if (shadowRoot) collect(shadowRoot, depth + 1);
        }
    };

    collect(document, 0);
    return {
        frameUrl: frameHref,
        pageTitle: cleanTitle(document.title),
        metadataTitle,
        iframes,
        videos,
    };
}

function executeFrameScan(tabId: number) {
    return chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        func: scanFrameDom,
    });
}

export async function scanTabFrames(tabId: number): Promise<FrameScanResult[]> {
    let results: Awaited<ReturnType<typeof executeFrameScan>> = [];
    try {
        results = await executeFrameScan(tabId);
    } catch {
        // Restricted pages (browser UI, extension stores) reject injection.
    }

    return results.flatMap((entry) =>
        entry.result ? [{ ...entry.result, frameId: entry.frameId }] : [],
    );
}
