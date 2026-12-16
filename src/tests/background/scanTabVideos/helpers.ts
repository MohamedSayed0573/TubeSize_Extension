import type {
    ObservedManifest,
    ObservedProgressiveTrack,
} from "@/entrypoints/background/pageVideos/mediaObserver";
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
        kind: "progressive",
        url,
        frameId: 0,
        observedAt: 1,
        observedBytes: 500_000,
        mimeHint: "video",
        ...overrides,
    };
}

function makeBox(type: string, body: Uint8Array): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(8 + body.byteLength);
    const view = new DataView(out.buffer);
    view.setUint32(0, out.byteLength);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    return out;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
    const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
        out.set(part, offset);
        offset += part.byteLength;
    }
    return out;
}

export function buildMp4InitBytes(options: {
    handlers: Array<"vide" | "soun">;
    durationSeconds?: number;
    width?: number;
    height?: number;
    fragmented?: boolean;
    truncateAt?: number;
    mdiaTailBytes?: number;
}): Uint8Array<ArrayBuffer> {
    const timescale = 1000;
    const durationTicks = Math.round((options.durationSeconds ?? 0) * timescale);

    const mvhdBody = new Uint8Array(24);
    const mvhdView = new DataView(mvhdBody.buffer);
    mvhdView.setUint32(12, timescale);
    mvhdView.setUint32(16, options.fragmented ? 0 : durationTicks);

    const moovChildren: Uint8Array[] = [makeBox("mvhd", mvhdBody)];

    if (options.fragmented && durationTicks > 0) {
        const mehdBody = new Uint8Array(8);
        new DataView(mehdBody.buffer).setUint32(4, durationTicks);
        moovChildren.push(makeBox("mvex", makeBox("mehd", mehdBody)));
    }

    for (const handler of options.handlers) {
        const hdlrBody = new Uint8Array(16);
        for (let i = 0; i < 4; i++) hdlrBody[8 + i] = handler.charCodeAt(i);

        const trakChildren: Uint8Array[] = [];
        if (handler === "vide" && options.width && options.height) {
            const tkhdBody = new Uint8Array(84);
            const tkhdView = new DataView(tkhdBody.buffer);
            tkhdView.setUint32(76, options.width << 16);
            tkhdView.setUint32(80, options.height << 16);
            trakChildren.push(makeBox("tkhd", tkhdBody));
        }
        const mdiaChildren: Uint8Array[] = [makeBox("hdlr", hdlrBody)];
        if (options.mdiaTailBytes) {
            mdiaChildren.push(makeBox("minf", new Uint8Array(options.mdiaTailBytes)));
        }
        trakChildren.push(makeBox("mdia", concatBytes(mdiaChildren)));
        moovChildren.push(makeBox("trak", concatBytes(trakChildren)));
    }

    const ftyp = makeBox("ftyp", new Uint8Array(8));
    const moov = makeBox("moov", concatBytes(moovChildren));
    const full = concatBytes([ftyp, moov]);
    return options.truncateAt ? full.slice(0, options.truncateAt) : full;
}
