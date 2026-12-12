import { storage as wxtStorage } from "@wxt-dev/storage";

export type ManifestMediaKind = "hls" | "dash";
type ObservedMediaKind = ManifestMediaKind | "progressive";
type ProgressiveTrackRole = "video" | "audio";

export type ObservedMedia = {
    kind: ObservedMediaKind;
    url: string;
    frameId: number;
    observedAt: number;
    /** Completed responses seen for this URL. Progressive tracks reuse one URL per byte range. */
    hits?: number;
    /** Sum of the observed response `Content-Length` headers, used to rank progressive tracks. */
    streamedBytes?: number;
    /** Role of a progressive track; split players serve video and audio as separate files. */
    track?: ProgressiveTrackRole;
    /** Provider-specific media identity, used to ignore preloads of other videos. */
    mediaGroup?: string;
    /** Provider-reported media duration, used to match tracks to the active player. */
    durationSeconds?: number;
};

type ObservedRequestDetails = Pick<
    chrome.webRequest.OnCompletedDetails,
    "tabId" | "frameId" | "type" | "url" | "statusCode" | "responseHeaders"
>;

type PersistedTabManifests = Array<[number, ObservedMedia[]]>;

export type ManifestObserver = {
    start(): () => void;
    getManifests(tabId: number): Promise<ObservedMedia[]>;
};

const MAX_ENTRIES_PER_TAB = 40;
const NO_TAB_ID = -1;
const MAIN_FRAME_ID = 0;
const MEDIA_REQUEST_TYPES = new Set(["xmlhttprequest", "media", "other"]);

// Progressive media is served as one file per track (often split by byte ranges),
// so URL paths identify a track while query strings carry the range offsets.
const PROGRESSIVE_MEDIA_EXTENSIONS = new Set([
    ".mp4",
    ".m4a",
    ".m4v",
    ".mov",
    ".webm",
    ".mp3",
    ".ogg",
    ".oga",
    ".ogv",
]);
// Adaptive-streaming segments already belong to an HLS/DASH manifest.
const MEDIA_SEGMENT_EXTENSIONS = new Set([".m4s", ".ts", ".aac", ".cmfv", ".cmfa"]);
const AUDIO_MEDIA_EXTENSIONS = new Set([".m4a", ".mp3", ".oga", ".ogg"]);

const manifestObserverSessionItem = wxtStorage.defineItem<PersistedTabManifests>(
    "session:manifestObserver",
);

function isExtensionUrl(url: string | undefined): boolean {
    return !!url && (url.startsWith("chrome-extension://") || url.startsWith("moz-extension://"));
}

function stripHash(url: string): string {
    const hashIndex = url.indexOf("#");
    return hashIndex === -1 ? url : url.slice(0, hashIndex);
}

function getResponseHeader(details: ObservedRequestDetails, name: string): string | undefined {
    const header = details.responseHeaders?.find(
        (candidate) => candidate.name.toLowerCase() === name,
    );
    return header?.value;
}

function getContentType(details: ObservedRequestDetails): string | undefined {
    return getResponseHeader(details, "content-type")?.split(";", 1)[0]?.trim().toLowerCase();
}

function getContentLength(details: ObservedRequestDetails): number | undefined {
    const value = Number(getResponseHeader(details, "content-length"));
    return Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
}

export function classifyManifestUrl(
    url: URL,
    contentType: string | undefined,
): ManifestMediaKind | undefined {
    const pathname = url.pathname.toLowerCase();
    const mimeType = contentType?.split(";", 1)[0]?.trim().toLowerCase();
    if (pathname.endsWith(".m3u8") || mimeType?.includes("mpegurl")) return "hls";
    if (pathname.endsWith(".mpd") || mimeType === "application/dash+xml") return "dash";
    return undefined;
}

/**
 * Progressive media is a single file per track, played through plain HTTP byte
 * ranges (with or without a `Range` header). MSE-based players such as Meta's
 * expose no usable `<video src>`, so these responses are the only URL evidence.
 */
function classifyProgressiveMedia(url: URL, contentType: string | undefined): boolean {
    const pathname = url.pathname.toLowerCase();
    const extension = pathname.slice(pathname.lastIndexOf("."));
    if (MEDIA_SEGMENT_EXTENSIONS.has(extension)) return false;

    const mimeType = contentType?.split(";", 1)[0]?.trim().toLowerCase();
    if (mimeType) {
        if (mimeType.includes("mpegurl") || mimeType === "application/dash+xml") return false;
        if (mimeType.startsWith("video/") || mimeType.startsWith("audio/")) return true;
    }
    return PROGRESSIVE_MEDIA_EXTENSIONS.has(extension);
}

// Meta (Facebook/Instagram) encodes track role and video id in the `efg` query
// parameter as base64 JSON (`vencode_tag` includes "audio" for audio tracks).
type TrackMetadata = {
    track: ProgressiveTrackRole;
    mediaGroup?: string;
    durationSeconds?: number;
};

function readEmbeddedTrackMetadata(url: URL): TrackMetadata | undefined {
    const raw = url.searchParams.get("efg");
    if (!raw) return undefined;
    try {
        const padding = Math.max(0, (4 - (raw.length % 4)) % 4);
        const padded = raw + "=".repeat(padding);
        const parsed: unknown = JSON.parse(atob(padded));
        if (typeof parsed !== "object" || parsed === null) return undefined;
        const tag =
            "vencode_tag" in parsed && typeof parsed.vencode_tag === "string"
                ? parsed.vencode_tag
                : "";
        const videoId = "video_id" in parsed ? parsed.video_id : undefined;
        const duration = "duration_s" in parsed ? Number(parsed.duration_s) : undefined;
        return {
            track: /audio/i.test(tag) ? "audio" : "video",
            ...(typeof videoId === "string" || typeof videoId === "number"
                ? { mediaGroup: String(videoId) }
                : undefined),
            ...(duration !== undefined && Number.isFinite(duration) && duration > 0
                ? { durationSeconds: duration }
                : undefined),
        };
    } catch {
        return undefined;
    }
}

function classifyProgressiveTrack(url: URL, contentType: string | undefined): TrackMetadata {
    const embedded = readEmbeddedTrackMetadata(url);
    if (embedded) return embedded;

    const pathname = url.pathname.toLowerCase();
    const extension = pathname.slice(pathname.lastIndexOf("."));
    const isAudio = contentType?.startsWith("audio/") || AUDIO_MEDIA_EXTENSIONS.has(extension);
    return { track: isAudio ? "audio" : "video" };
}

function entryIdentity(entry: ObservedMedia): string {
    if (entry.kind !== "progressive") return entry.url;
    try {
        const parsed = new URL(entry.url);
        return `${parsed.origin}${parsed.pathname}`;
    } catch {
        return entry.url;
    }
}

function upsertEntry(entries: readonly ObservedMedia[], entry: ObservedMedia): ObservedMedia[] {
    const identity = entryIdentity(entry);
    const index = entries.findIndex(
        (candidate) => candidate.frameId === entry.frameId && entryIdentity(candidate) === identity,
    );
    const next = entries.filter((_, candidateIndex) => candidateIndex !== index);
    if (index === -1) {
        next.push(entry);
    } else {
        const existing = entries[index]!;
        next.push({
            ...existing,
            url: entry.url,
            observedAt: entry.observedAt,
            hits: (existing.hits ?? 0) + (entry.hits ?? 1),
            streamedBytes: (existing.streamedBytes ?? 0) + (entry.streamedBytes ?? 0),
            mediaGroup: existing.mediaGroup ?? entry.mediaGroup,
            durationSeconds: existing.durationSeconds ?? entry.durationSeconds,
        });
    }
    return next.slice(-MAX_ENTRIES_PER_TAB);
}

export function createManifestObserver(): ManifestObserver {
    const tabs = new Map<number, ObservedMedia[]>();
    const lastTabUrl = new Map<number, string>();
    let queue: Promise<void> | undefined;
    let stopListening: (() => void) | undefined;

    async function hydrate() {
        const raw = await manifestObserverSessionItem.getValue().catch(() => undefined);
        if (!Array.isArray(raw)) return;
        for (const [tabId, entries] of raw) {
            if (entries.length > 0) {
                tabs.set(tabId, entries.slice(-MAX_ENTRIES_PER_TAB));
            }
        }
    }

    function ensureHydrated(): Promise<void> {
        queue ??= hydrate();
        return queue;
    }

    function mutate(fn: () => boolean | void) {
        const previous = ensureHydrated();
        queue = (async () => {
            await previous;
            if (fn() !== false) {
                await manifestObserverSessionItem.setValue([...tabs.entries()]).catch(() => {});
            }
        })();
    }

    function record(tabId: number, entry: ObservedMedia) {
        mutate(() => {
            tabs.set(tabId, upsertEntry(tabs.get(tabId) ?? [], entry));
        });
    }

    function clearSubFrame(tabId: number, frameId: number) {
        if (tabId === NO_TAB_ID || frameId <= MAIN_FRAME_ID) return;
        mutate(() => {
            const existingMedia = tabs.get(tabId);
            if (!existingMedia) return false;
            const remaining = existingMedia.filter((entry) => entry.frameId !== frameId);
            if (remaining.length === existingMedia.length) return false;
            if (remaining.length > 0) {
                tabs.set(tabId, remaining);
            } else {
                tabs.delete(tabId);
            }
            return true;
        });
    }

    function clearTab(tabId: number) {
        mutate(() => tabs.delete(tabId));
    }

    function observeRequest(details: ObservedRequestDetails) {
        if (details.tabId === NO_TAB_ID) return;
        if (!MEDIA_REQUEST_TYPES.has(details.type)) return;
        if (details.statusCode >= 400 || isExtensionUrl(details.url)) return;

        let url: URL;
        try {
            url = new URL(details.url);
        } catch {
            return;
        }
        if (url.protocol !== "http:" && url.protocol !== "https:") return;

        const contentType = getContentType(details);
        const kind =
            classifyManifestUrl(url, contentType) ??
            (classifyProgressiveMedia(url, contentType) ? "progressive" : undefined);
        if (!kind) return;

        record(details.tabId, {
            kind,
            url: url.href,
            frameId: details.frameId,
            observedAt: Date.now(),
            ...(kind === "progressive"
                ? {
                      ...classifyProgressiveTrack(url, contentType),
                      hits: 1,
                      streamedBytes: getContentLength(details) ?? 0,
                  }
                : undefined),
        });
    }

    function onBeforeFrameRequest(
        details: chrome.webRequest.OnBeforeRequestDetails,
    ): chrome.webRequest.BlockingResponse | undefined {
        if (details.tabId !== NO_TAB_ID) {
            if (details.type === "main_frame") {
                lastTabUrl.set(details.tabId, stripHash(details.url));
                clearTab(details.tabId);
            } else if (details.type === "sub_frame" && !isExtensionUrl(details.url)) {
                clearSubFrame(details.tabId, details.frameId);
            }
        }
        return undefined;
    }

    function onRequestCompleted(details: chrome.webRequest.OnCompletedDetails) {
        observeRequest(details);
    }

    function onTabUpdated(tabId: number, changeInfo: chrome.tabs.OnUpdatedInfo) {
        if (!changeInfo.url) return;
        const normalized = stripHash(changeInfo.url);
        const previous = lastTabUrl.get(tabId);
        lastTabUrl.set(tabId, normalized);
        if (previous !== normalized) {
            clearTab(tabId);
        }
    }

    function onTabRemoved(tabId: number) {
        lastTabUrl.delete(tabId);
        clearTab(tabId);
    }

    return {
        start() {
            if (stopListening) return stopListening;

            chrome.webRequest.onBeforeRequest.addListener(onBeforeFrameRequest, {
                urls: ["<all_urls>"],
                types: ["main_frame", "sub_frame"],
            });
            chrome.webRequest.onCompleted.addListener(
                onRequestCompleted,
                { urls: ["<all_urls>"], types: ["xmlhttprequest", "media", "other"] },
                ["responseHeaders"],
            );
            chrome.tabs.onUpdated.addListener(onTabUpdated);
            chrome.tabs.onRemoved.addListener(onTabRemoved);

            const stop = () => {
                if (stopListening !== stop) return;
                stopListening = undefined;
                chrome.webRequest.onBeforeRequest.removeListener(onBeforeFrameRequest);
                chrome.webRequest.onCompleted.removeListener(onRequestCompleted);
                chrome.tabs.onUpdated.removeListener(onTabUpdated);
                chrome.tabs.onRemoved.removeListener(onTabRemoved);
            };

            stopListening = stop;
            return stop;
        },
        async getManifests(tabId) {
            await ensureHydrated();
            return (tabs.get(tabId) ?? []).map((entry) => Object.assign({}, entry));
        },
    };
}
