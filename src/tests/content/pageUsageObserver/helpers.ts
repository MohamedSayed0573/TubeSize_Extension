import { afterEach, expect, jest } from "bun:test";

import type { Traffic } from "@app-types/types";

import {
    createPageUsageObserver,
    SITE_USAGE_EVENT,
} from "@/entrypoints/genericObserver.content/observer";

import { NativeResponse } from "../../happyDom";

export const FLUSH_INTERVAL_MS = 3_000;

export const flushAsync = async () => {
    await jest.advanceTimersByTimeAsync(0);
};

export const readProp = (proto: object, key: string) =>
    Object.getOwnPropertyDescriptor(proto, key)?.value as unknown;

export const rtcStats = (...rows: Array<Record<string, unknown> & { id: string }>) =>
    new Map(rows.map((row) => [row.id, row]));

export function toRequestUrl(input: RequestInfo | URL): string {
    return input instanceof Request ? input.url : input.toString();
}

export function makeStreamResponse(chunks: number[], headers?: Record<string, string>): Response {
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            for (const size of chunks) controller.enqueue(new Uint8Array(size));
            controller.close();
        },
    });
    return new NativeResponse(stream, { headers });
}

export function emitMessage(target: EventTarget, data: unknown): { propagationStopped: boolean } {
    let delivered = false;
    const probe = () => {
        delivered = true;
    };
    target.addEventListener("message", probe, { once: true });
    target.dispatchEvent(new MessageEvent("message", { data }));
    target.removeEventListener("message", probe);
    return { propagationStopped: !delivered };
}

export class FakeXMLHttpRequest extends EventTarget {
    static sources = new Map<string, { status: number; responseText: string }>();

    responseURL = "";
    readyState = 0;
    status = 0;
    responseText = "";
    private headers = new Map<string, string>();
    private requestedUrl = "";
    readonly upload = new EventTarget();
    method = "";
    sendError?: Error;
    onSend?: () => void;

    open(method: string, url: string | URL) {
        this.requestedUrl = new URL(url, "https://example.com").href;
        this.method = method;
        this.responseURL = "";
        this.readyState = 1;
        this.status = 0;
        this.dispatchEvent(new Event("readystatechange"));
    }

    /** Fires the events a finished request does. A failed one never gets a `responseURL`. */
    finish(responseURL = this.requestedUrl) {
        this.responseURL = responseURL;
        // Once for the headers, once when done.
        for (const type of ["readystatechange", "readystatechange", "load"]) {
            this.dispatchEvent(new Event(type));
        }
        this.dispatchEvent(new ProgressEvent("loadend"));
    }

    /** Reports how much of the body was sent, as browsers do when the page listens for it. */
    progressUpload(loaded: number) {
        this.upload.dispatchEvent(new ProgressEvent("progress", { loaded }));
    }

    setResponseHeader(name: string, value: string) {
        this.headers.set(name.toLowerCase(), value);
    }

    getAllResponseHeaders(): string {
        return [...this.headers].map(([name, value]) => `${name}: ${value}\r\n`).join("");
    }

    getResponseHeader(name: string): string | null {
        return this.headers.get(name.toLowerCase()) ?? null;
    }

    send(_body?: unknown) {
        if (this.sendError) throw this.sendError;
        this.onSend?.();
        const entry = FakeXMLHttpRequest.sources.get(this.requestedUrl);
        if (!entry) return;
        this.status = entry.status;
        this.responseText = entry.responseText;
    }

    emitProgress(loaded: number, type: "progress" | "loadend" = "progress") {
        this.responseURL ||= this.requestedUrl;
        this.readyState = type === "loadend" ? 4 : 3;
        // A stopped request ends with nothing loaded and no status.
        this.status = type === "loadend" && loaded === 0 ? 0 : 200;
        this.dispatchEvent(new ProgressEvent(type, { loaded }));
    }
}

const xhrMethods = Object.getOwnPropertyDescriptors(FakeXMLHttpRequest.prototype);

/** A worker has its own XMLHttpRequest, which the page's patches do not reach. */
export function createWorkerXhrClass(): typeof FakeXMLHttpRequest {
    class WorkerXMLHttpRequest extends FakeXMLHttpRequest {}
    const { constructor: _, ...methods } = xhrMethods;
    Object.defineProperties(WorkerXMLHttpRequest.prototype, methods);
    Object.setPrototypeOf(WorkerXMLHttpRequest.prototype, EventTarget.prototype);
    return WorkerXMLHttpRequest;
}

export function sendXhr(url: string, steps: Array<[number, "progress" | "loadend"]>, cl?: string) {
    const xhr = new FakeXMLHttpRequest();
    xhr.open("GET", url);
    if (cl) xhr.setResponseHeader("Content-Length", cl);
    xhr.send();
    for (const [loaded, type] of steps) xhr.emitProgress(loaded, type);
}

export class FakeWorker extends EventTarget {
    static constructed: Array<{ url: unknown; options?: WorkerOptions }> = [];
    static throwOnUrl?: (url: string) => boolean;

    readonly url: unknown;
    readonly options?: WorkerOptions;

    constructor(url: string | URL, options?: WorkerOptions) {
        super();
        this.url = url;
        this.options = options;
        if (typeof url === "string" && FakeWorker.throwOnUrl?.(url)) {
            throw new Error("CSP blocked blob worker");
        }
        FakeWorker.constructed.push({ url, options });
    }
}

export class FakeWebSocket extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;

    readonly url: string;
    readonly sent: unknown[] = [];
    readyState: number = FakeWebSocket.OPEN;
    throwOnSend?: Error;

    constructor(url: string | URL) {
        super();
        this.url = String(url);
    }

    send(data: unknown) {
        if (this.throwOnSend) throw this.throwOnSend;
        if (this.readyState === FakeWebSocket.CONNECTING) throw new Error("InvalidStateError");
        if (this.readyState !== FakeWebSocket.OPEN) return;
        this.sent.push(data);
    }

    emitClose() {
        this.readyState = FakeWebSocket.CLOSED;
        this.dispatchEvent(new Event("close"));
    }
}

export class FakeRTCPeerConnection extends EventTarget {
    connectionState: RTCPeerConnectionState = "connected";
    closed = false;
    nextStats: Map<string, Record<string, unknown>> = new Map();
    statsQueue: Array<() => Promise<Map<string, Record<string, unknown>>>> = [];
    getStatsCalls = 0;

    getStats(): Promise<RTCStatsReport> {
        this.getStatsCalls += 1;
        const queued = this.statsQueue.shift();
        if (queued) return queued();
        if (this.closed) return Promise.reject(new Error("Peer connection is closed"));
        return Promise.resolve(new Map(this.nextStats));
    }

    close() {
        this.closed = true;
        this.connectionState = "closed";
    }

    emitConnectionState(state: RTCPeerConnectionState) {
        this.connectionState = state;
        this.dispatchEvent(new Event("connectionstatechange"));
    }
}

// Happy DOM inherits `clone` and leaves out FormData's tag; browsers define both on the class itself.
export class BrowserRequest extends Request {
    override clone(): Request {
        return super.clone();
    }
}

class BrowserFormData extends FormData {
    readonly [Symbol.toStringTag] = "FormData";
}

type FakedGlobals = typeof globalThis & {
    navigation?: EventTarget;
    RTCPeerConnection?: typeof RTCPeerConnection;
    webkitRTCPeerConnection?: typeof RTCPeerConnection;
};

export function setupPageUsageObserverHarness() {
    const cleanups: Array<() => void> = [];

    afterEach(() => {
        while (cleanups.length > 0) cleanups.pop()?.();
    });

    function setupHarness(
        baseFetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
        options?: { includeWebkitRtc?: boolean; countUploads?: boolean },
    ) {
        FakeXMLHttpRequest.sources.clear();
        FakeWorker.constructed = [];
        FakeWorker.throwOnUrl = undefined;

        const scope = globalThis as FakedGlobals;
        const saved = {
            fetch: scope.fetch,
            Request: scope.Request,
            FormData: scope.FormData,
            navigation: scope.navigation,
            XMLHttpRequest: scope.XMLHttpRequest,
            Worker: scope.Worker,
            WebSocket: scope.WebSocket,
            RTCPeerConnection: scope.RTCPeerConnection,
            webkitRTCPeerConnection: scope.webkitRTCPeerConnection,
        };

        const defaultFetch = (baseFetch ??
            (async () => makeStreamResponse([1_000, 2_500]))) as unknown as typeof fetch;
        scope.fetch = defaultFetch;
        scope.XMLHttpRequest = FakeXMLHttpRequest as unknown as typeof XMLHttpRequest;
        scope.Worker = FakeWorker as unknown as typeof Worker;
        scope.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
        scope.RTCPeerConnection = FakeRTCPeerConnection as unknown as typeof RTCPeerConnection;
        scope.webkitRTCPeerConnection = options?.includeWebkitRtc
            ? (FakeRTCPeerConnection as unknown as typeof RTCPeerConnection)
            : undefined;

        scope.Request = BrowserRequest;
        scope.FormData = BrowserFormData;

        const navigation = new EventTarget();
        Object.defineProperty(scope, "navigation", {
            value: navigation,
            configurable: true,
            writable: true,
        });
        const baseSendBeacon = jest.fn((_url: string | URL, _data?: BodyInit | null) => true);
        const beaconDesc = Object.getOwnPropertyDescriptor(Navigator.prototype, "sendBeacon");
        Object.defineProperty(Navigator.prototype, "sendBeacon", {
            value: baseSendBeacon,
            configurable: true,
            writable: true,
        });

        const createdBlobs = new Map<string, Blob>();
        const revokedUrls: string[] = [];
        let blobSeq = 0;
        const createUrlSpy = jest.spyOn(URL, "createObjectURL").mockImplementation((obj: Blob) => {
            const id = `blob:https://example.com/wrapped-${++blobSeq}`;
            createdBlobs.set(id, obj);
            return id;
        });
        const revokeUrlSpy = jest
            .spyOn(URL, "revokeObjectURL")
            .mockImplementation((url: string) => {
                revokedUrls.push(url);
            });

        jest.useFakeTimers();
        // The tests request from their own site. The setup file puts the address back.
        (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(
            "https://example.com/",
        );

        const errors: unknown[] = [];
        const errorSpy = jest.spyOn(console, "error").mockImplementation((err: unknown) => {
            errors.push(err);
        });

        const reports: Traffic[] = [];
        const posted: number[] = [];
        const uploaded: number[] = [];
        const onUsage = (event: Event) => {
            expect(event).toBeInstanceOf(CustomEvent);
            const { detail } = event as CustomEvent<Traffic>;
            reports.push(detail);
            if (detail.downloaded > 0) posted.push(detail.downloaded);
            if (detail.uploaded > 0) uploaded.push(detail.uploaded);
        };
        window.addEventListener(SITE_USAGE_EVENT, onUsage);

        const observer = createPageUsageObserver({
            countUploads: options?.countUploads ?? true,
        });

        cleanups.push(() => {
            observer.dispose();
            window.removeEventListener(SITE_USAGE_EVENT, onUsage);
            delete (document as unknown as Record<string, unknown>).visibilityState;
            createUrlSpy.mockRestore();
            revokeUrlSpy.mockRestore();
            errorSpy.mockRestore();
            Object.assign(scope, saved);
            if (beaconDesc) Object.defineProperty(Navigator.prototype, "sendBeacon", beaconDesc);
            else Reflect.deleteProperty(Navigator.prototype, "sendBeacon");
        });

        return {
            observer,
            scope,
            defaultFetch,
            navigation,
            baseSendBeacon,
            reports,
            posted,
            uploaded,
            errors,
            createdBlobs,
            revokedUrls,
            triggerTick: () => {
                jest.advanceTimersByTime(FLUSH_INTERVAL_MS);
            },
            triggerPageHide: () => window.dispatchEvent(new Event("pagehide")),
            triggerVisibilityChange: (state: DocumentVisibilityState) => {
                Object.defineProperty(document, "visibilityState", {
                    value: state,
                    configurable: true,
                });
                document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
            },
        };
    }

    return { cleanups, setupHarness };
}
