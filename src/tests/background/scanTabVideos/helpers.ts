import type {
    ObservedManifest,
    ObservedProgressiveTrack,
} from "@/entrypoints/background/pageVideos/manifestObserver";
import type { FrameScanResult } from "@/entrypoints/background/pageVideos/scanTabFrames";

type ScannedVideo = FrameScanResult["videos"][number];
type ExecuteScriptResult = Array<{
    frameId: number;
    result?: Omit<FrameScanResult, "frameId"> | null;
}>;

export function makeBeforeRequestDetails(
    overrides: Partial<chrome.webRequest.OnBeforeRequestDetails> = {},
): chrome.webRequest.OnBeforeRequestDetails {
    return {
        documentLifecycle: "active",
        frameId: 0,
        frameType: "outermost_frame",
        method: "GET",
        parentFrameId: -1,
        requestId: "req-1",
        tabId: 1,
        timeStamp: 1_700_000_000_000,
        type: "main_frame",
        url: "https://example.com/page",
        ...overrides,
    };
}

export function makeCompletedDetails(
    overrides: Partial<chrome.webRequest.OnCompletedDetails> = {},
): chrome.webRequest.OnCompletedDetails {
    return {
        documentLifecycle: "active",
        frameId: 0,
        frameType: "outermost_frame",
        method: "GET",
        parentFrameId: -1,
        requestId: "req-1",
        tabId: 1,
        timeStamp: 1_700_000_000_000,
        type: "xmlhttprequest",
        url: "https://cdn.example.com/master.m3u8",
        fromCache: false,
        statusCode: 200,
        statusLine: "HTTP/1.1 200 OK",
        responseHeaders: [],
        ...overrides,
    };
}

export function stubScriptingExecuteScript(
    executeScript: () => Promise<ExecuteScriptResult>,
): () => void {
    const originalScripting = chrome.scripting;
    Object.defineProperty(chrome, "scripting", {
        configurable: true,
        value: { executeScript },
    });
    return () => {
        Object.defineProperty(chrome, "scripting", {
            configurable: true,
            value: originalScripting,
        });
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
    overrides: Partial<Omit<ObservedManifest, "url">> = {},
): ObservedManifest {
    return {
        kind: url.endsWith(".mpd") ? "dash" : "hls",
        url,
        frameId: 0,
        observedAt: 1,
        ...overrides,
    };
}

export function makeProgressiveTrack(
    url: string,
    overrides: Partial<Omit<ObservedProgressiveTrack, "url">> = {},
): ObservedProgressiveTrack {
    return {
        kind: "progressive-video",
        url,
        frameId: 0,
        observedAt: 1,
        observedBytes: 500_000,
        ...overrides,
    };
}
