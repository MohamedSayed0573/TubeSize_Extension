import { storage as wxtStorage } from "@wxt-dev/storage";

type ObservedMediaKind = "hls" | "dash";

export type ObservedMedia = {
    kind: ObservedMediaKind;
    url: string;
    frameId: number;
    observedAt: number;
};

type ObservedRequestDetails = Pick<
    chrome.webRequest.OnCompletedDetails,
    "tabId" | "frameId" | "type" | "url" | "statusCode" | "responseHeaders"
>;

type PersistedTabManifests = Array<[number, ObservedMedia[]]>;

export type ManifestObserver = {
    start(): () => void;
    observeRequest(details: ObservedRequestDetails): void;
    getManifests(tabId: number): Promise<ObservedMedia[]>;
    clearTab(tabId: number): void;
};

export type ManifestObserverOptions = {
    maxEntriesPerTab?: number;
};

const NO_TAB_ID = -1;
const MAIN_FRAME_ID = 0;
const MEDIA_REQUEST_TYPES = new Set(["xmlhttprequest", "media", "other"]);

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

function getContentType(details: ObservedRequestDetails): string | undefined {
    const header = details.responseHeaders?.find(
        (candidate) => candidate.name.toLowerCase() === "content-type",
    );
    return header?.value?.split(";", 1)[0]?.trim().toLowerCase() || undefined;
}

export function classifyManifestUrl(
    url: URL,
    contentType: string | undefined,
): ObservedMediaKind | undefined {
    const pathname = url.pathname.toLowerCase();
    const mimeType = contentType?.split(";", 1)[0]?.trim().toLowerCase();
    if (pathname.endsWith(".m3u8") || mimeType?.includes("mpegurl")) return "hls";
    if (pathname.endsWith(".mpd") || mimeType === "application/dash+xml") return "dash";
    return undefined;
}

function upsertEntry(
    entries: readonly ObservedMedia[],
    entry: ObservedMedia,
    maxEntriesPerTab: number,
): ObservedMedia[] {
    const next = entries.filter(
        (candidate) => candidate.frameId !== entry.frameId || candidate.url !== entry.url,
    );
    next.push(entry);
    return next.slice(-maxEntriesPerTab);
}

export function createManifestObserver(options: ManifestObserverOptions = {}): ManifestObserver {
    const maxEntriesPerTab = options.maxEntriesPerTab ?? 20;

    const tabs = new Map<number, ObservedMedia[]>();
    const lastTabUrl = new Map<number, string>();
    let queue: Promise<void> | undefined;
    let stopListening: (() => void) | undefined;

    async function hydrate() {
        const raw = await manifestObserverSessionItem.getValue().catch(() => undefined);
        if (!Array.isArray(raw)) return;
        for (const [tabId, entries] of raw) {
            if (entries.length > 0) {
                tabs.set(tabId, entries.slice(-maxEntriesPerTab));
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
            tabs.set(tabId, upsertEntry(tabs.get(tabId) ?? [], entry, maxEntriesPerTab));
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

        const kind = classifyManifestUrl(url, getContentType(details));
        if (!kind) return;

        record(details.tabId, {
            kind,
            url: url.href,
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
        observeRequest,
        async getManifests(tabId) {
            await ensureHydrated();
            return (tabs.get(tabId) ?? []).map((entry) => Object.assign({}, entry));
        },
        clearTab,
    };
}
