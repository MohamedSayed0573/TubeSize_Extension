import { afterEach, describe, expect, jest, test } from "bun:test";
import vm from "node:vm";

import {
    createPageUsageObserver,
    hasPositiveContentLength,
    isCountableRequestUrl,
    SITE_USAGE_EVENT,
} from "@lib/pageUsageObserver";

const flushAsync = () => new Promise<void>((resolve) => setTimeout(resolve, 10));

const readProp = (proto: object, key: string) =>
    Object.getOwnPropertyDescriptor(proto, key)?.value as unknown;

const rtcStats = (...rows: Array<Record<string, unknown> & { id: string }>) =>
    new Map(rows.map((row) => [row.id, row]));

function toRequestUrl(input: RequestInfo | URL): string {
    return input instanceof Request ? input.url : input.toString();
}

function makeStreamResponse(chunks: number[], headers?: Record<string, string>): Response {
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            for (const size of chunks) controller.enqueue(new Uint8Array(size));
            controller.close();
        },
    });
    return new Response(stream, { headers });
}

function emitMessage(target: EventTarget, data: unknown): { propagationStopped: boolean } {
    let delivered = false;
    const probe = () => {
        delivered = true;
    };
    target.addEventListener("message", probe, { once: true });
    target.dispatchEvent(new MessageEvent("message", { data }));
    target.removeEventListener("message", probe);
    return { propagationStopped: !delivered };
}

class FakeXMLHttpRequest extends EventTarget {
    static sources = new Map<string, { status: number; responseText: string }>();

    responseURL = "";
    status = 0;
    responseText = "";
    private headers = new Map<string, string>();
    private requestedUrl = "";

    open(_method: string, url: string | URL) {
        this.requestedUrl = String(url);
        this.responseURL = this.requestedUrl;
    }

    setResponseHeader(name: string, value: string) {
        this.headers.set(name.toLowerCase(), value);
    }

    getResponseHeader(name: string): string | null {
        return this.headers.get(name.toLowerCase()) ?? null;
    }

    send() {
        const entry = FakeXMLHttpRequest.sources.get(this.requestedUrl);
        if (!entry) return;
        this.status = entry.status;
        this.responseText = entry.responseText;
    }

    emitProgress(loaded: number, type: "progress" | "loadend" = "progress") {
        this.dispatchEvent(new ProgressEvent(type, { loaded }));
    }
}

function sendXhr(url: string, steps: Array<[number, "progress" | "loadend"]>, cl?: string) {
    const xhr = new FakeXMLHttpRequest();
    xhr.open("GET", url);
    if (cl) xhr.setResponseHeader("Content-Length", cl);
    xhr.send();
    for (const [loaded, type] of steps) xhr.emitProgress(loaded, type);
}

class FakeWorker extends EventTarget {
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

class FakeWebSocket extends EventTarget {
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

class FakeRTCPeerConnection extends EventTarget {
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

type RtcGlobals = typeof globalThis & {
    RTCPeerConnection?: typeof RTCPeerConnection;
    webkitRTCPeerConnection?: typeof RTCPeerConnection;
};

const cleanups: Array<() => void> = [];

afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
});

function setupHarness(
    baseFetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
    options?: { includeWebkitRtc?: boolean },
) {
    FakeXMLHttpRequest.sources.clear();
    FakeWorker.constructed = [];
    FakeWorker.throwOnUrl = undefined;

    const scope = globalThis as RtcGlobals;
    const saved = {
        fetch: scope.fetch,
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

    const createdBlobs = new Map<string, Blob>();
    const revokedUrls: string[] = [];
    let blobSeq = 0;
    const createUrlSpy = jest.spyOn(URL, "createObjectURL").mockImplementation((obj: Blob) => {
        const id = `blob:https://example.com/wrapped-${++blobSeq}`;
        createdBlobs.set(id, obj);
        return id;
    });
    const revokeUrlSpy = jest.spyOn(URL, "revokeObjectURL").mockImplementation((url: string) => {
        revokedUrls.push(url);
    });

    let intervalTick: (() => void) | undefined;
    let intervalMs: number | undefined;
    let intervalCleared = false;
    const setIntervalSpy = jest.spyOn(globalThis, "setInterval").mockImplementation(((
        cb: () => void,
        ms?: number,
    ) => {
        intervalTick = cb;
        intervalMs = ms;
        return 42 as unknown as ReturnType<typeof setInterval>;
    }) as typeof setInterval);
    const clearIntervalSpy = jest.spyOn(globalThis, "clearInterval").mockImplementation(() => {
        intervalCleared = true;
    });

    const errors: unknown[] = [];
    const errorSpy = jest.spyOn(console, "error").mockImplementation((err: unknown) => {
        errors.push(err);
    });

    const posted: number[] = [];
    const onUsage = (event: Event) => {
        expect(event).toBeInstanceOf(CustomEvent);
        posted.push((event as CustomEvent<number>).detail);
    };
    window.addEventListener(SITE_USAGE_EVENT, onUsage);

    const observer = createPageUsageObserver();

    cleanups.push(() => {
        observer.dispose();
        window.removeEventListener(SITE_USAGE_EVENT, onUsage);
        delete (document as unknown as Record<string, unknown>).visibilityState;
        createUrlSpy.mockRestore();
        revokeUrlSpy.mockRestore();
        setIntervalSpy.mockRestore();
        clearIntervalSpy.mockRestore();
        errorSpy.mockRestore();
        Object.assign(scope, saved);
    });

    return {
        observer,
        scope,
        defaultFetch,
        posted,
        errors,
        createdBlobs,
        revokedUrls,
        triggerTick: () => intervalTick?.(),
        triggerPageHide: () => window.dispatchEvent(new Event("pagehide")),
        triggerVisibilityChange: (state: DocumentVisibilityState) => {
            Object.defineProperty(document, "visibilityState", {
                value: state,
                configurable: true,
            });
            document.dispatchEvent(new Event("visibilitychange"));
        },
        getIntervalMs: () => intervalMs,
        isIntervalCleared: () => intervalCleared,
    };
}

describe("hasPositiveContentLength", () => {
    test("returns true only for finite positive numeric header values", () => {
        for (const valid of ["1", "200000", " 42 "]) {
            expect(hasPositiveContentLength(valid)).toBe(true);
        }
        for (const invalid of [null, undefined, "", "   ", "0", "-50", "NaN", "Infinity", "bad"]) {
            expect(hasPositiveContentLength(invalid)).toBe(false);
        }
    });
});

describe("isCountableRequestUrl", () => {
    test("allows http(s) URLs including relative paths and skips non-network schemes", () => {
        expect(isCountableRequestUrl("https://example.com/stream", undefined)).toBe(true);
        expect(isCountableRequestUrl("http://127.0.0.1:8080/chunk", undefined)).toBe(true);
        expect(isCountableRequestUrl("", "/api/stream", "https://example.com/app/")).toBe(true);
        expect(
            isCountableRequestUrl(
                "",
                new Request("https://example.com/req"),
                "https://example.com/",
            ),
        ).toBe(true);
        expect(
            isCountableRequestUrl(
                "",
                new URL("https://example.com/url"),
                "blob:https://example.com/w",
            ),
        ).toBe(true);

        for (const [input, base] of [
            ["data:text/plain;base64,SGVsbG8=", "https://example.com/"],
            ["blob:https://example.com/1234", "https://example.com/"],
            ["chrome-extension://abcdef/asset.js", "https://example.com/"],
            ["moz-extension://1234-5678/asset.js", "https://example.com/"],
            ["/relative.js", "chrome-extension://abcdef/page.html"],
        ] as const) {
            expect(isCountableRequestUrl("", input, base)).toBe(false);
        }
    });
});

describe("createPageUsageObserver", () => {
    test("counts streamed fetch responses without Content-Length and skips positive Content-Length and non-network schemes", async () => {
        const harness = setupHarness(async (input) => {
            const url = toRequestUrl(input);
            if (url.endsWith("/fixed")) {
                return new Response(new Uint8Array(5_000), {
                    headers: { "content-length": "5000" },
                });
            }
            if (url.endsWith("/infinity")) {
                return makeStreamResponse([600], { "content-length": "Infinity" });
            }
            return makeStreamResponse([1_200, 800]);
        });
        harness.observer.install();
        expect(harness.getIntervalMs()).toBe(3000);

        for (const req of [
            "https://example.com/fixed",
            "https://example.com/stream",
            "https://example.com/infinity",
            "/relative/stream",
            "data:text/plain;base64,SGVsbG8=",
            "blob:https://example.com/local-blob",
            "chrome-extension://abcdef/chunk.js",
            "moz-extension://1234-5678/chunk.js",
            new Request("data:application/octet-stream,abc"),
        ]) {
            await (await globalThis.fetch(req)).arrayBuffer();
        }
        await flushAsync();

        harness.triggerTick();
        harness.triggerTick();
        expect(harness.posted).toEqual([4_600]);
        expect(harness.errors).toEqual([]);
    });

    test("counts live fetch chunks as caller reads with backpressure, preserves metadata, counts clones once, and propagates errors/cancel", async () => {
        let pulls = 0;
        let canceled = false;
        const chunks = [new Uint8Array(1_500), new Uint8Array(900)];
        const harness = setupHarness(async (input) => {
            const url = toRequestUrl(input);
            if (url.endsWith("/abort")) {
                return new Response(
                    new ReadableStream<Uint8Array>({
                        start(controller) {
                            const abortErr = new Error("aborted");
                            abortErr.name = "AbortError";
                            controller.error(abortErr);
                        },
                    }),
                );
            }
            if (url.endsWith("/cloned")) {
                return makeStreamResponse([700, 300], { "x-demo": "ok" });
            }
            if (url.endsWith("/no-content")) {
                return new Response(null, { status: 204 });
            }
            const res = new Response(
                new ReadableStream<Uint8Array>(
                    {
                        pull(controller) {
                            pulls += 1;
                            const next = chunks.shift();
                            if (next) controller.enqueue(next);
                            else controller.close();
                        },
                        cancel() {
                            canceled = true;
                        },
                    },
                    { highWaterMark: 0 },
                ),
                { status: 201, statusText: "Created", headers: { "x-stream": "yes" } },
            );
            Object.defineProperties(res, {
                url: { value: "https://example.com/live" },
                redirected: { value: true },
                type: { value: "cors" },
            });
            return res;
        });
        harness.observer.install();

        // Backpressure: nothing is pulled or counted until the caller reads.
        const liveRes = await globalThis.fetch("https://example.com/live");
        expect(liveRes.status).toBe(201);
        expect(liveRes.statusText).toBe("Created");
        expect(liveRes.headers.get("x-stream")).toBe("yes");
        expect(liveRes.url).toBe("https://example.com/live");
        expect(liveRes.redirected).toBe(true);
        expect(liveRes.type).toBe("cors");
        await flushAsync();
        harness.observer.flush();
        expect(pulls).toBe(0);
        expect(harness.posted).toEqual([]);

        // Reading one chunk pulls and counts only that chunk; canceling propagates upstream.
        const reader = liveRes.body!.getReader();
        const first = await reader.read();
        expect(first.value?.byteLength).toBe(1_500);
        expect(pulls).toBe(1);
        harness.observer.flush();
        expect(harness.posted).toEqual([1_500]);

        await reader.cancel();
        expect(canceled).toBe(true);

        // Cloning the wrapped response counts each upstream chunk once across both branches.
        const clonedRes = await globalThis.fetch("https://example.com/cloned");
        const [a, b] = await Promise.all([
            clonedRes.clone().arrayBuffer(),
            clonedRes.arrayBuffer(),
        ]);
        expect(a.byteLength).toBe(1_000);
        expect(b.byteLength).toBe(1_000);
        harness.observer.flush();
        expect(harness.posted).toEqual([1_500, 1_000]);

        // Null-body 204 responses pass through untouched, and stream errors reject cleanly without console.error.
        const noContent = await globalThis.fetch("https://example.com/no-content");
        expect(noContent.status).toBe(204);
        const abortRes = await globalThis.fetch("https://example.com/abort");
        await expect(abortRes.arrayBuffer()).rejects.toThrow("aborted");
        expect(harness.errors).toEqual([]);
    });

    test("counts incremental XHR progress without Content-Length and skips positive Content-Length and non-network URLs", () => {
        const harness = setupHarness();
        harness.observer.install();

        sendXhr("https://example.com/chunked", [
            [400, "progress"],
            [1_000, "progress"],
            [1_000, "loadend"],
        ]);
        sendXhr("https://example.com/bad-cl", [[300, "loadend"]], "Infinity");
        sendXhr("https://example.com/fixed", [[4_096, "loadend"]], "4096");
        for (const ignored of [
            "blob:https://example.com/1234",
            "data:text/plain;base64,SGVsbG8=",
            "chrome-extension://abcdef/asset.js",
            "moz-extension://1234-5678/asset.js",
        ]) {
            sendXhr(ignored, [[500, "loadend"]]);
        }

        harness.observer.flush();
        expect(harness.posted).toEqual([1_300]);
    });

    test("re-hosts classic and module blob: workers, revokes wrapped URLs, relays usage, and keeps non-blob workers native", async () => {
        const harness = setupHarness();
        harness.observer.install();

        const spawnBlob = (id: string, source: string, options?: WorkerOptions) => {
            const url = `blob:https://example.com/${id}`;
            FakeXMLHttpRequest.sources.set(url, { status: 200, responseText: source });
            const worker = new globalThis.Worker(url, options) as unknown as FakeWorker;
            FakeXMLHttpRequest.sources.delete(url);
            return { url, worker };
        };

        // Classic blob worker: wraps, revokes on WORKER_READY, relays valid usage only, preserves app messages.
        const { worker: classic } = spawnBlob("classic", "self.originalLoaded = true;");
        const classicWrapped = FakeWorker.constructed[0]?.url as string;
        expect(classicWrapped.startsWith("blob:https://example.com/wrapped-")).toBe(true);
        expect(emitMessage(classic, { type: "WORKER_READY" }).propagationStopped).toBe(true);
        expect(harness.revokedUrls).toEqual([classicWrapped]);
        expect(
            emitMessage(classic, { type: "WORKER_USAGE", bytes: 4_096 }).propagationStopped,
        ).toBe(true);
        expect(
            emitMessage(classic, { type: "WORKER_USAGE", bytes: Number.NaN }).propagationStopped,
        ).toBe(true);
        expect(emitMessage(classic, { type: "APP_DATA", ok: true }).propagationStopped).toBe(false);
        harness.observer.flush();
        expect(harness.posted).toEqual([4_096]);

        // Module blob worker: single inlined blob, preserves options, revokes on ready/error/CSP throw.
        const { worker: modOk } = spawnBlob("mod-ok", "export const loaded = true;", {
            type: "module",
            name: "stream-mod",
        });
        const modWrapped = FakeWorker.constructed[1]?.url as string;
        expect(FakeWorker.constructed[1]?.options).toEqual({ type: "module", name: "stream-mod" });
        expect(
            (await harness.createdBlobs.get(modWrapped)!.text()).endsWith(
                ";\nexport const loaded = true;",
            ),
        ).toBe(true);
        expect(emitMessage(modOk, { type: "WORKER_READY" }).propagationStopped).toBe(true);
        expect(harness.revokedUrls).toHaveLength(2);

        const { worker: modErr } = spawnBlob("mod-err", "export {};");
        modErr.dispatchEvent(new Event("error"));
        expect(harness.revokedUrls).toHaveLength(3);

        FakeWorker.throwOnUrl = (url) => url.startsWith("blob:https://example.com/wrapped-");
        const { url: blockedModUrl, worker: modFallback } = spawnBlob("mod-csp", "export {};", {
            type: "module",
        });
        expect(modFallback).toBeInstanceOf(FakeWorker);
        expect(FakeWorker.constructed.at(-1)).toEqual({
            url: blockedModUrl,
            options: { type: "module" },
        });
        expect(harness.revokedUrls).toHaveLength(4);

        // Non-blob and TrustedScriptURL-like workers stay native without wrapping.
        FakeWorker.throwOnUrl = undefined;
        const trustedScriptUrl = { toString: () => "blob:https://example.com/trusted-worker" };
        const nativeUrls: unknown[] = [
            "https://example.com/worker.js",
            "http://localhost:8080/worker.js",
            "data:text/javascript,postMessage(1)",
            trustedScriptUrl,
        ];
        const beforeNative = FakeWorker.constructed.length;
        for (const url of nativeUrls) {
            expect(new globalThis.Worker(url as string)).toBeInstanceOf(FakeWorker);
        }
        expect(FakeWorker.constructed.slice(beforeNative).map((e) => e.url)).toEqual(nativeUrls);
    });

    test("worker bootstrap meters fetch, XHR, and WebSocket and forwards chunks immediately for pagehide", async () => {
        const harness = setupHarness();
        harness.observer.install();

        const blobUrl = "blob:https://example.com/bootstrap-worker";
        FakeXMLHttpRequest.sources.set(blobUrl, {
            status: 200,
            responseText: "self.originalLoaded = true;",
        });
        const worker = new globalThis.Worker(blobUrl) as unknown as FakeWorker;
        const wrappedUrl = FakeWorker.constructed[0]?.url as string;
        const bootstrapSource = await harness.createdBlobs.get(wrappedUrl)!.text();

        class WorkerXhr extends FakeXMLHttpRequest {
            override send() {
                // Isolated from the page's patched FakeXMLHttpRequest.prototype.send.
            }
        }
        class WorkerWs extends FakeWebSocket {
            override send(data: unknown) {
                if (this.throwOnSend) throw this.throwOnSend;
                this.sent.push(data);
            }
        }

        let liveController!: ReadableStreamDefaultController<Uint8Array>;
        const workerPosted: unknown[] = [];
        const fakeSelf: Record<string, unknown> = {
            location: { href: wrappedUrl },
            postMessage: (msg: unknown) => {
                workerPosted.push(msg);
                emitMessage(worker, msg);
            },
            fetch: async (input: string) => {
                if (input.endsWith("/fixed")) {
                    return new Response(new Uint8Array(2_000), {
                        headers: { "content-length": "2000" },
                    });
                }
                if (input.endsWith("/infinity")) {
                    return makeStreamResponse([700], { "content-length": "Infinity" });
                }
                if (input.endsWith("/live")) {
                    return new Response(
                        new ReadableStream<Uint8Array>({
                            start(controller) {
                                liveController = controller;
                            },
                        }),
                    );
                }
                return makeStreamResponse([400]);
            },
            XMLHttpRequest: WorkerXhr,
            WebSocket: WorkerWs,
        };
        vm.runInNewContext(bootstrapSource, {
            self: fakeSelf,
            URL,
            TextEncoder,
            Blob,
            ArrayBuffer,
            Uint8Array,
            MessageEvent,
            ProgressEvent,
            ReadableStream,
            Response,
        });

        expect(fakeSelf.originalLoaded).toBe(true);
        const workerFetch = fakeSelf.fetch as (u: string) => Promise<Response>;
        await (await workerFetch("https://example.com/fixed")).arrayBuffer();
        await (await workerFetch("https://example.com/infinity")).arrayBuffer();
        await (await workerFetch("data:text/plain;base64,SGVsbG8=")).arrayBuffer();
        await (await workerFetch("chrome-extension://abcdef/script.js")).arrayBuffer();
        const liveRes = await workerFetch("https://example.com/live");
        const liveReader = liveRes.body!.getReader();
        liveController.enqueue(new Uint8Array(500));
        liveController.enqueue(new Uint8Array(0));
        await liveReader.read();
        await liveReader.read();

        const xhr = new (fakeSelf.XMLHttpRequest as typeof WorkerXhr)();
        xhr.open("GET", "https://example.com/chunked");
        xhr.send();
        xhr.emitProgress(250, "progress");
        xhr.emitProgress(600, "loadend");

        const fixedXhr = new (fakeSelf.XMLHttpRequest as typeof WorkerXhr)();
        fixedXhr.open("GET", "https://example.com/fixed");
        fixedXhr.setResponseHeader("Content-Length", "900");
        fixedXhr.send();
        fixedXhr.emitProgress(900, "loadend");

        const PatchedWorkerWs = fakeSelf.WebSocket as typeof WorkerWs;
        const ws = new PatchedWorkerWs("wss://stream.example.com/ws");
        ws.send("hello");
        emitMessage(ws, "🚀");
        emitMessage(ws, new Uint8Array(new ArrayBuffer(10), 2, 3));
        ws.throwOnSend = new Error("closed");
        expect(() => ws.send("dropped")).toThrow("closed");

        const extWs = new PatchedWorkerWs("chrome-extension://abcdef/ws");
        extWs.send("ignored");
        emitMessage(extWs, "ignored");

        await flushAsync();
        expect(workerPosted).toEqual([
            { type: "WORKER_READY" },
            { type: "WORKER_USAGE", bytes: 700 },
            { type: "WORKER_USAGE", bytes: 500 },
            { type: "WORKER_USAGE", bytes: 250 },
            { type: "WORKER_USAGE", bytes: 350 },
            { type: "WORKER_USAGE", bytes: 5 },
            { type: "WORKER_USAGE", bytes: 4 },
            { type: "WORKER_USAGE", bytes: 3 },
        ]);

        // Tab closes before any interval tick: worker chunks are already page-side and flush once.
        harness.triggerPageHide();
        harness.triggerTick();
        harness.triggerPageHide();
        expect(harness.posted).toEqual([1_812]);
    });

    test("tracks WebSocket incoming and outgoing payloads across UTF-8, same-realm, and cross-realm binary types", () => {
        const harness = setupHarness();
        harness.observer.install();

        const ws = new globalThis.WebSocket(
            "wss://stream.example.com/live",
        ) as unknown as FakeWebSocket;
        const received: unknown[] = [];
        ws.addEventListener("message", (event) => received.push((event as MessageEvent).data));

        const foreignBuf = vm.runInNewContext("new ArrayBuffer(64)") as ArrayBuffer;
        const foreignSab = vm.runInNewContext("new SharedArrayBuffer(32)") as SharedArrayBuffer;
        const foreignView = vm.runInNewContext(
            "new Uint8Array(new ArrayBuffer(20), 4, 9)",
        ) as Uint8Array;
        const foreignBlob = { [Symbol.toStringTag]: "Blob", size: 128 };
        const foreignFile = { [Symbol.toStringTag]: "File", size: 256 };
        expect(foreignBuf instanceof ArrayBuffer).toBe(false);

        const incomingCases: Array<[unknown, number]> = [
            ["hello", 5],
            ["🚀", 4],
            [new Uint8Array(new ArrayBuffer(12), 4, 3), 3],
            [new ArrayBuffer(8), 8],
            [new Blob(["café"]), 5],
            [foreignBuf, 64],
            [foreignBlob, 128],
        ];
        for (const [payload, expectedBytes] of incomingCases) {
            expect(emitMessage(ws, payload).propagationStopped).toBe(false);
            harness.observer.flush();
            expect(harness.posted.at(-1)).toBe(expectedBytes);
        }
        expect(received).toHaveLength(incomingCases.length);

        const outgoingCases: Array<[unknown, number]> = [
            ["ping", 4],
            [new DataView(new ArrayBuffer(16), 2, 6), 6],
            [new File(["1234567"], "a.txt"), 7],
            [12_345, 5],
            [foreignBuf, 64],
            [foreignSab, 32],
            [foreignView, 9],
            [foreignBlob, 128],
            [foreignFile, 256],
        ];
        for (const [payload, expectedBytes] of outgoingCases) {
            ws.send(payload);
            harness.observer.flush();
            expect(harness.posted.at(-1)).toBe(expectedBytes);
        }
        expect(ws.sent.slice(-5)).toEqual([
            foreignBuf,
            foreignSab,
            foreignView,
            foreignBlob,
            foreignFile,
        ]);
    });

    test("WebSocket coerces stateful objects once, preserves constants and subclassing, and ignores non-OPEN, failed, closed, and non-network sockets", () => {
        const harness = setupHarness();
        harness.observer.install();

        const PatchedWs = globalThis.WebSocket;
        expect([PatchedWs.CONNECTING, PatchedWs.OPEN, PatchedWs.CLOSING, PatchedWs.CLOSED]).toEqual(
            [0, 1, 2, 3],
        );

        const ws = new PatchedWs("wss://stream.example.com/live") as unknown as FakeWebSocket;
        let conversions = 0;
        ws.send({
            toString() {
                conversions += 1;
                if (conversions > 1) throw new Error("Converted twice");
                return `seq-${conversions}`;
            },
        });
        expect(conversions).toBe(1);
        expect(ws.sent.at(-1)).toBe("seq-1");

        ws.throwOnSend = new Error("send-failed");
        expect(() => ws.send("dropped")).toThrow("send-failed");
        ws.throwOnSend = undefined;

        ws.readyState = FakeWebSocket.CLOSING;
        ws.send("closing");
        ws.readyState = FakeWebSocket.CLOSED;
        ws.send("closed");
        ws.readyState = FakeWebSocket.CONNECTING;
        expect(() => ws.send("connecting")).toThrow("InvalidStateError");

        const rel = new PatchedWs("/socket") as unknown as FakeWebSocket;
        rel.send("ok");
        emitMessage(rel, "hi");

        for (const url of [
            "chrome-extension://abcdef/ws",
            "moz-extension://1234-5678/ws",
            "data:text/plain,hello",
            "blob:https://example.com/1234",
        ]) {
            const ignored = new PatchedWs(url) as unknown as FakeWebSocket;
            ignored.send("ignored");
            emitMessage(ignored, "ignored");
        }

        class CustomSocket extends (PatchedWs as unknown as typeof FakeWebSocket) {}
        const custom = new CustomSocket("ws://localhost:8080/feed");
        expect(custom).toBeInstanceOf(CustomSocket);
        custom.send("sub");
        emitMessage(custom, "msg");

        harness.observer.flush();
        expect(harness.posted).toEqual([5 + 2 + 2 + 3 + 3]);

        ws.emitClose();
        emitMessage(ws, "after-close");
        harness.observer.flush();
        expect(harness.posted).toEqual([15]);
    });

    test("samples RTCPeerConnection transport deltas across ticks, visibilitychange, and close (including webkit alias)", async () => {
        const harness = setupHarness(undefined, { includeWebkitRtc: true });
        harness.observer.install();
        expect(harness.scope.webkitRTCPeerConnection).toBe(harness.scope.RTCPeerConnection);

        const pc = new harness.scope.RTCPeerConnection() as unknown as FakeRTCPeerConnection;
        pc.nextStats = rtcStats(
            { id: "t1", type: "transport", bytesReceived: 1_000, bytesSent: 500 },
            { id: "cp1", type: "candidate-pair", bytesReceived: 999, bytesSent: 499 },
            { id: "in1", type: "inbound-rtp", bytesReceived: 900 },
        );

        const xhr = new FakeXMLHttpRequest();
        xhr.open("GET", "https://example.com/chunk");
        xhr.send();
        xhr.emitProgress(300, "loadend");

        harness.triggerTick();
        expect(harness.posted).toEqual([300]);
        await flushAsync();
        expect(harness.posted).toEqual([300, 1_500]);

        pc.nextStats = rtcStats(
            { id: "t1", type: "transport", bytesReceived: 1_800, bytesSent: 900 },
            { id: "cp1", type: "candidate-pair", bytesReceived: 5_000, bytesSent: 5_000 },
        );
        harness.triggerVisibilityChange("hidden");
        await flushAsync();
        expect(harness.posted).toEqual([300, 1_500, 1_200]);

        pc.nextStats = rtcStats({
            id: "t1",
            type: "transport",
            bytesReceived: 2_000,
            bytesSent: 1_000,
        });
        pc.close();
        expect(pc.closed).toBe(true);
        await flushAsync();
        harness.observer.flush();
        expect(harness.posted).toEqual([300, 1_500, 1_200, 300]);

        const callsAfterClose = pc.getStatsCalls;
        harness.triggerTick();
        await flushAsync();
        expect(pc.getStatsCalls).toBe(callsAfterClose);
    });

    test("RTCPeerConnection falls back to candidate-pair and stream tiers, clamps non-finite/decreasing counters, and stops on closed state", async () => {
        const harness = setupHarness();
        harness.observer.install();

        const pcPair = new harness.scope.RTCPeerConnection() as unknown as FakeRTCPeerConnection;
        pcPair.nextStats = rtcStats(
            { id: "t1", type: "transport", bytesReceived: 0, bytesSent: 0 },
            { id: "cp1", type: "candidate-pair", bytesReceived: -50, bytesSent: Number.NaN },
        );
        harness.triggerTick();
        await flushAsync();
        expect(harness.posted).toEqual([]);

        pcPair.nextStats = rtcStats(
            { id: "t1", type: "transport", bytesReceived: 0, bytesSent: 0 },
            { id: "cp1", type: "candidate-pair", bytesReceived: 500, bytesSent: 250 },
        );
        harness.triggerTick();
        await flushAsync();
        expect(harness.posted).toEqual([750]);

        pcPair.nextStats = rtcStats({
            id: "cp1",
            type: "candidate-pair",
            bytesReceived: 400,
            bytesSent: Number.POSITIVE_INFINITY,
        });
        harness.triggerTick();
        await flushAsync();
        expect(harness.posted).toEqual([750]);

        pcPair.nextStats = rtcStats(
            { id: "cp1", type: "candidate-pair", bytesReceived: 500, bytesSent: 250 },
            { id: "cp2", type: "candidate-pair", bytesReceived: 300, bytesSent: 150 },
        );
        pcPair.emitConnectionState("closed");
        await flushAsync();
        harness.observer.flush();
        expect(harness.posted).toEqual([750, 450]);

        const callsAfterClosed = pcPair.getStatsCalls;
        harness.triggerTick();
        await flushAsync();
        expect(pcPair.getStatsCalls).toBe(callsAfterClosed);

        const pcStream = new harness.scope.RTCPeerConnection() as unknown as FakeRTCPeerConnection;
        pcStream.nextStats = rtcStats(
            { id: "in1", type: "inbound-rtp", bytesReceived: 600, bytesSent: 999 },
            { id: "out1", type: "outbound-rtp", bytesSent: 300, bytesReceived: 888 },
            { id: "dc1", type: "data-channel", bytesReceived: 100, bytesSent: 50 },
        );
        harness.triggerTick();
        await flushAsync();
        expect(harness.posted).toEqual([750, 450, 1_050]);
    });

    test("flushes buffered bytes on visibilitychange (hidden) and pagehide without double-counting", async () => {
        const harness = setupHarness(async () => makeStreamResponse([1_200, 800]));
        harness.observer.install();

        await (await globalThis.fetch("https://example.com/stream")).arrayBuffer();
        await flushAsync();

        harness.triggerVisibilityChange("visible");
        expect(harness.posted).toEqual([]);

        harness.triggerVisibilityChange("hidden");
        harness.triggerPageHide();
        expect(harness.posted).toEqual([2_000]);

        const xhr = new FakeXMLHttpRequest();
        xhr.open("GET", "https://example.com/final-chunk");
        xhr.send();
        xhr.emitProgress(600, "loadend");

        harness.triggerPageHide();
        harness.triggerPageHide();
        expect(harness.posted).toEqual([2_000, 600]);
    });

    test("dispose restores patched globals, clears interval, detaches listeners, and is idempotent", async () => {
        const baseFetch = jest.fn(async () => makeStreamResponse([1_000]));
        const baseXhrSend = readProp(FakeXMLHttpRequest.prototype, "send");
        const baseWsSend = readProp(FakeWebSocket.prototype, "send");
        const baseRtcClose = readProp(FakeRTCPeerConnection.prototype, "close");
        const removeWindowSpy = jest.spyOn(window, "removeEventListener");
        const removeDocumentSpy = jest.spyOn(document, "removeEventListener");
        cleanups.push(() => {
            removeWindowSpy.mockRestore();
            removeDocumentSpy.mockRestore();
        });

        const harness = setupHarness(baseFetch, { includeWebkitRtc: true });
        harness.observer.install();
        harness.observer.install();

        expect(globalThis.fetch).not.toBe(baseFetch as unknown as typeof fetch);
        expect(readProp(FakeXMLHttpRequest.prototype, "send")).not.toBe(baseXhrSend);
        expect(globalThis.Worker).not.toBe(FakeWorker as unknown as typeof Worker);
        expect(globalThis.WebSocket).not.toBe(FakeWebSocket as unknown as typeof WebSocket);
        expect(readProp(FakeWebSocket.prototype, "send")).not.toBe(baseWsSend);
        expect(harness.scope.RTCPeerConnection).not.toBe(
            FakeRTCPeerConnection as unknown as typeof RTCPeerConnection,
        );
        expect(readProp(FakeRTCPeerConnection.prototype, "close")).not.toBe(baseRtcClose);

        const blobUrl = "blob:https://example.com/worker-dispose";
        FakeXMLHttpRequest.sources.set(blobUrl, { status: 200, responseText: "1;" });
        const worker = new globalThis.Worker(blobUrl) as unknown as FakeWorker;
        const ws = new globalThis.WebSocket(
            "wss://example.com/dispose",
        ) as unknown as FakeWebSocket;

        harness.observer.dispose();
        harness.observer.dispose();

        expect(harness.isIntervalCleared()).toBe(true);
        expect(removeWindowSpy).toHaveBeenCalledWith("pagehide", expect.any(Function));
        expect(removeDocumentSpy).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
        expect(globalThis.fetch).toBe(baseFetch as unknown as typeof fetch);
        expect(readProp(FakeXMLHttpRequest.prototype, "send")).toBe(baseXhrSend);
        expect(globalThis.Worker).toBe(FakeWorker as unknown as typeof Worker);
        expect(globalThis.WebSocket).toBe(FakeWebSocket as unknown as typeof WebSocket);
        expect(readProp(FakeWebSocket.prototype, "send")).toBe(baseWsSend);
        expect(harness.scope.RTCPeerConnection).toBe(
            FakeRTCPeerConnection as unknown as typeof RTCPeerConnection,
        );
        expect(harness.scope.webkitRTCPeerConnection).toBe(
            FakeRTCPeerConnection as unknown as typeof RTCPeerConnection,
        );
        expect(readProp(FakeRTCPeerConnection.prototype, "close")).toBe(baseRtcClose);

        await (await globalThis.fetch("https://example.com/after-dispose")).arrayBuffer();
        const xhr = new FakeXMLHttpRequest();
        xhr.open("GET", "https://example.com/after-dispose");
        xhr.send();
        xhr.emitProgress(2_000, "loadend");
        expect(emitMessage(worker, { type: "WORKER_USAGE", bytes: 3_000 }).propagationStopped).toBe(
            false,
        );
        emitMessage(ws, "after-dispose");
        ws.send("after-dispose");
        harness.triggerVisibilityChange("hidden");
        harness.triggerPageHide();
        harness.observer.flush();
        expect(harness.posted).toEqual([]);
    });

    test("ignores late fetch, XHR, WebSocket, and RTCPeerConnection events from a prior installation after dispose and reinstall", async () => {
        let firstStreamController!: ReadableStreamDefaultController<Uint8Array>;
        let firstStreamCanceled = false;
        let fetchCount = 0;

        const harness = setupHarness(async () => {
            fetchCount += 1;
            if (fetchCount === 1) {
                return new Response(
                    new ReadableStream<Uint8Array>({
                        start(controller) {
                            firstStreamController = controller;
                        },
                        cancel() {
                            firstStreamCanceled = true;
                        },
                    }),
                );
            }
            return makeStreamResponse([750]);
        });
        harness.observer.install();

        const firstRes = await globalThis.fetch("https://example.com/first");
        const staleXhr = new FakeXMLHttpRequest();
        staleXhr.open("GET", "https://example.com/stale-xhr");
        staleXhr.send();
        const staleWs = new globalThis.WebSocket(
            "wss://example.com/stale",
        ) as unknown as FakeWebSocket;
        const stalePc = new harness.scope.RTCPeerConnection() as unknown as FakeRTCPeerConnection;
        let resolveStaleStats!: (map: Map<string, Record<string, unknown>>) => void;
        stalePc.statsQueue.push(
            () =>
                new Promise((resolve) => {
                    resolveStaleStats = resolve;
                }),
        );
        harness.triggerTick();
        await flushAsync();

        harness.observer.dispose();
        harness.observer.install();

        firstStreamController.enqueue(new Uint8Array(5_000));
        const staleReader = firstRes.body!.getReader();
        expect((await staleReader.read()).value?.byteLength).toBe(5_000);
        staleXhr.emitProgress(3_000, "loadend");
        emitMessage(staleWs, "stale-ws");
        resolveStaleStats(
            rtcStats({ id: "t1", type: "transport", bytesReceived: 9_999, bytesSent: 0 }),
        );

        await (await globalThis.fetch("https://example.com/fresh")).arrayBuffer();
        const freshXhr = new FakeXMLHttpRequest();
        freshXhr.open("GET", "https://example.com/fresh-xhr");
        freshXhr.send();
        freshXhr.emitProgress(250, "loadend");

        await flushAsync();
        expect(harness.posted).toEqual([]);

        harness.observer.flush();
        expect(harness.posted).toEqual([1_000]);

        await staleReader.cancel();
        expect(firstStreamCanceled).toBe(true);
    });
});
