import type {
    ManifestObserverStorage,
    ObservedMedia,
} from "@/entrypoints/background/pageVideos/manifestObserver";
import type { FrameScanResult } from "@/entrypoints/background/pageVideos/scanTabVideos";

type ScannedVideo = FrameScanResult["videos"][number];

export function makeRequest(
    overrides: Partial<
        Pick<
            chrome.webRequest.OnCompletedDetails,
            "tabId" | "frameId" | "type" | "url" | "statusCode" | "responseHeaders"
        >
    > = {},
) {
    return {
        tabId: 1,
        frameId: 0,
        type: "xmlhttprequest" as const,
        url: "https://cdn.example.com/master.m3u8",
        statusCode: 200,
        responseHeaders: [] as chrome.webRequest.HttpHeader[],
        ...overrides,
    };
}

export function makeVideo(overrides: Partial<ScannedVideo> = {}): ScannedVideo {
    return {
        sources: [],
        isPlaying: false,
        ...overrides,
    };
}

export function makeFrame(overrides: Partial<FrameScanResult> = {}): FrameScanResult {
    return {
        frameId: 0,
        frameUrl: "https://example.com/page",
        iframes: [],
        videos: [],
        ...overrides,
    };
}

export function makeObserved(
    url: string,
    overrides: Partial<Omit<ObservedMedia, "url">> = {},
): ObservedMedia {
    return {
        kind: url.endsWith(".mpd") ? "dash" : "hls",
        url,
        frameId: 0,
        observedAt: 1,
        ...overrides,
    };
}

export function createMemoryStorage(): ManifestObserverStorage {
    let saved: Awaited<ReturnType<ManifestObserverStorage["get"]>> = null;
    return {
        async get() {
            return structuredClone(saved);
        },
        async set(value) {
            saved = structuredClone(value);
        },
    };
}
