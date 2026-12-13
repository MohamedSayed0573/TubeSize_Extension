import { storage as wxtStorage } from "@wxt-dev/storage";

type ManifestKind = "hls" | "dash";
type ProgressiveTrackKind = "progressive-video" | "progressive-audio";

export type ObservedManifest = {
    kind: ManifestKind;
    url: string;
    frameId: number;
    observedAt: number;
};

export type ObservedProgressiveTrack = {
    kind: ProgressiveTrackKind;
    url: string;
    frameId: number;
    observedAt: number;
    observedBytes: number;
    totalBytes?: number;
};

export type ObservedMedia = ObservedManifest | ObservedProgressiveTrack;

type ObservedRequestDetails = Pick<
    chrome.webRequest.OnCompletedDetails,
    "tabId" | "frameId" | "type" | "url" | "statusCode" | "responseHeaders"
>;

type PersistedTabManifests = Array<[number, ObservedMedia[]]>;

export type ManifestObserver = {
    start(): () => void;
    getObservedMedia(tabId: number): Promise<ObservedMedia[]>;
};

// Manifests and progressive tracks are capped separately so a burst of
// progressive chunks never evicts the manifest that takes precedence over them.
const MAX_ENTRIES_PER_KIND_PER_TAB = 20;
const NO_TAB_ID = -1;
const MAIN_FRAME_ID = 0;
const MEDIA_REQUEST_TYPES = new Set(["xmlhttprequest", "media", "other"]);
const SEGMENT_PATH_PATTERN = /\.(?:ts|m4s|m4i|vtt)$/;
const BYTE_RANGE_QUERY_PARAMS = new Set(["bytestart", "byteend", "range"]);
const MIN_UNRANGED_TRACK_BYTES: Record<ProgressiveTrackKind, number> = {
    "progressive-video": 100_000,
    "progressive-audio": 16_000,
};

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

function getHeader(details: ObservedRequestDetails, name: string): string | undefined {
    return details.responseHeaders?.find((candidate) => candidate.name.toLowerCase() === name)
        ?.value;
}

function getContentType(details: ObservedRequestDetails): string | undefined {
    return getHeader(details, "content-type")?.split(";", 1)[0]?.trim().toLowerCase() || undefined;
}

function parsePositiveInteger(value: string | undefined): number | undefined {
    if (!value || !/^\d+$/.test(value)) return undefined;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function parseContentRangeTotal(value: string | undefined): number | undefined {
    return parsePositiveInteger(/^bytes\s+\d+-\d+\/(\d+)$/i.exec(value?.trim() ?? "")?.[1]);
}

export function isManifest(entry: ObservedMedia): entry is ObservedManifest {
    return entry.kind === "hls" || entry.kind === "dash";
}

export function classifyManifestUrl(
    url: URL,
    contentType: string | undefined,
): ManifestKind | undefined {
    const pathname = url.pathname.toLowerCase();
    const mimeType = contentType?.split(";", 1)[0]?.trim().toLowerCase();
    if (pathname.endsWith(".m3u8") || mimeType?.includes("mpegurl")) return "hls";
    if (pathname.endsWith(".mpd") || mimeType === "application/dash+xml") return "dash";
    return undefined;
}

function classifyProgressiveTrack(
    url: URL,
    contentType: string | undefined,
): ProgressiveTrackKind | undefined {
    if (!contentType || contentType === "video/mp2t") return undefined;
    if (SEGMENT_PATH_PATTERN.test(url.pathname.toLowerCase())) return undefined;
    if (contentType.startsWith("video/")) return "progressive-video";
    if (contentType.startsWith("audio/")) return "progressive-audio";
    return undefined;
}

// Rewrites the raw query string (instead of URLSearchParams) so signed URLs
// keep their exact encoding. Returns whether any byte-range param was removed.
function stripByteRangeParams(url: URL): boolean {
    const pairs = url.search.slice(1).split("&");
    const kept = pairs.filter((pair) => {
        const rawKey = pair.split("=", 1)[0] ?? "";
        let key = rawKey;
        try {
            key = decodeURIComponent(rawKey);
        } catch {
            // Keep the raw key when it is not valid percent-encoding.
        }
        return !BYTE_RANGE_QUERY_PARAMS.has(key.toLowerCase());
    });
    if (kept.length === pairs.length) return false;
    url.search = kept.join("&");
    return true;
}

function observeProgressiveTrack(
    details: ObservedRequestDetails,
    url: URL,
    contentType: string | undefined,
): Omit<ObservedProgressiveTrack, "frameId" | "observedAt"> | undefined {
    const kind = classifyProgressiveTrack(url, contentType);
    if (!kind) return undefined;

    const contentRange = getHeader(details, "content-range");
    const totalBytes = parseContentRangeTotal(contentRange);
    const chunkBytes = parsePositiveInteger(getHeader(details, "content-length")?.trim());
    const hasRangeQuery = stripByteRangeParams(url);
    const minBytes = MIN_UNRANGED_TRACK_BYTES[kind];

    // A known total settles it; otherwise a ranged transfer or a large chunk qualifies.
    const qualifies =
        totalBytes === undefined
            ? (details.statusCode === 206 && contentRange !== undefined) ||
              hasRangeQuery ||
              (chunkBytes ?? 0) >= minBytes
            : totalBytes >= minBytes;
    if (!qualifies) return undefined;

    return {
        kind,
        url: url.href,
        observedBytes: chunkBytes ?? 0,
        ...(totalBytes === undefined ? undefined : { totalBytes }),
    };
}

function mergeEntry(existing: ObservedMedia | undefined, entry: ObservedMedia): ObservedMedia {
    if (!existing || isManifest(entry) || existing.kind !== entry.kind) return entry;
    const totalBytes = entry.totalBytes ?? existing.totalBytes;
    return {
        ...entry,
        observedBytes: existing.observedBytes + entry.observedBytes,
        ...(totalBytes === undefined ? undefined : { totalBytes }),
    };
}

function upsertEntry(entries: readonly ObservedMedia[], entry: ObservedMedia): ObservedMedia[] {
    const isSameTrack = (candidate: ObservedMedia) =>
        candidate.frameId === entry.frameId && candidate.url === entry.url;
    const merged = mergeEntry(entries.find(isSameTrack), entry);
    const next = [...entries.filter((candidate) => !isSameTrack(candidate)), merged];
    const sameCategory = next.filter((candidate) => isManifest(candidate) === isManifest(merged));
    const overflow = new Set(sameCategory.slice(0, -MAX_ENTRIES_PER_KIND_PER_TAB));
    return overflow.size > 0 ? next.filter((candidate) => !overflow.has(candidate)) : next;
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
                tabs.set(tabId, entries);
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
        const manifestKind = classifyManifestUrl(url, contentType);
        const observed = manifestKind
            ? { kind: manifestKind, url: url.href }
            : observeProgressiveTrack(details, url, contentType);
        if (!observed) return;

        record(details.tabId, {
            ...observed,
            frameId: details.frameId,
            observedAt: Date.now(),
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
        async getObservedMedia(tabId) {
            await ensureHydrated();
            return (tabs.get(tabId) ?? []).map((entry) => Object.assign({}, entry));
        },
    };
}
