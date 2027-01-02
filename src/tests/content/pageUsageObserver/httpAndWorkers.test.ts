import { describe, expect, jest, test } from "bun:test";
import vm from "node:vm";

import {
    hasPositiveContentLength,
    isCountableRequestUrl,
} from "@/entrypoints/genericObserver.content/observer";

import { NativeResponse } from "../../happyDom";
import {
    createWorkerXhrClass,
    FLUSH_INTERVAL_MS,
    FakeWebSocket,
    FakeWorker,
    FakeXMLHttpRequest,
    emitMessage,
    flushAsync,
    makeStreamResponse,
    sendXhr,
    setupPageUsageObserverHarness,
    toRequestUrl,
} from "./helpers";

const { setupHarness } = setupPageUsageObserverHarness();

function spawnBlobWorker(id: string, source: string, options?: WorkerOptions) {
    const url = `blob:https://example.com/${id}`;
    FakeXMLHttpRequest.sources.set(url, { status: 200, responseText: source });
    const worker = new globalThis.Worker(url, options) as unknown as FakeWorker;
    FakeXMLHttpRequest.sources.delete(url);
    return { url, worker };
}

function setupLongFetch() {
    const source = { cancelReason: undefined as unknown };
    let chunksLeft = 5_000;
    const harness = setupHarness(
        async () =>
            new NativeResponse(
                new ReadableStream<Uint8Array>({
                    pull(controller) {
                        controller.enqueue(new Uint8Array(100));
                        chunksLeft -= 1;
                        if (chunksLeft === 0) controller.close();
                    },
                    cancel(reason) {
                        source.cancelReason = reason ?? "cancelled";
                    },
                }),
            ),
    );
    harness.observer.install();
    return { harness, source };
}

async function fetchBody() {
    const { body } = await globalThis.fetch("https://example.com/long");
    if (!body) throw new Error("Expected a body");
    return body;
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

describe("createPageUsageObserver HTTP and workers", () => {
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

        jest.advanceTimersByTime(FLUSH_INTERVAL_MS - 1);
        expect(harness.posted).toEqual([]);

        jest.advanceTimersByTime(1);
        expect(harness.posted).toEqual([4_600]);

        harness.triggerTick();
        expect(harness.posted).toEqual([4_600]);
        expect(harness.errors).toEqual([]);
    });

    test("counts live fetch chunks before stream close and ignores AbortError", async () => {
        let streamController!: ReadableStreamDefaultController<Uint8Array>;
        const harness = setupHarness(async (input) => {
            if (toRequestUrl(input).endsWith("/abort")) {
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
            return new Response(
                new ReadableStream<Uint8Array>({
                    start(controller) {
                        streamController = controller;
                    },
                }),
            );
        });
        harness.observer.install();

        await globalThis.fetch("https://example.com/live");
        streamController.enqueue(new Uint8Array(1_500));
        await flushAsync();
        harness.observer.flush();
        expect(harness.posted).toEqual([1_500]);

        streamController.enqueue(new Uint8Array(900));
        streamController.close();
        await globalThis.fetch("https://example.com/abort");
        await flushAsync();
        harness.observer.flush();

        expect(harness.posted).toEqual([1_500, 900]);
        expect(harness.errors).toEqual([]);
    });

    describe("when the page stops reading a response early", () => {
        test.each<[string, (body: ReadableStream<Uint8Array>) => Promise<unknown>]>([
            ["body.cancel()", (body) => body.cancel()],
            [
                "reader.cancel()",
                async (body) => {
                    const reader = body.getReader();
                    await reader.read();
                    await reader.cancel();
                },
            ],
            [
                "leaving a for await loop",
                async (body) => {
                    for await (const chunk of body) if (chunk.byteLength > 0) break;
                },
            ],
        ])("%s stops the download", async (_name, stop) => {
            const { harness, source } = setupLongFetch();

            await stop(await fetchBody());

            expect(source.cancelReason).toBeDefined();
            expect(harness.errors).toEqual([]);
        });

        test("the page's cancel reason reaches the source", async () => {
            const { source } = setupLongFetch();
            await (await fetchBody()).cancel("not needed");
            expect(source.cancelReason).toContain("not needed");
        });
    });

    test("keeps counting a cancelled response while the page reads its clone", async () => {
        const harness = setupHarness(async () => makeStreamResponse([300, 200]));
        harness.observer.install();

        const response = await globalThis.fetch("https://example.com/cloned");
        const clone = response.clone();
        void response.body?.cancel();
        expect((await clone.arrayBuffer()).byteLength).toBe(500);

        await flushAsync();
        harness.observer.flush();
        expect(harness.posted).toEqual([500]);
    });

    test("leaves response bodies working as the page expects", async () => {
        const harness = setupHarness(async () => makeStreamResponse([300, 200]));
        harness.observer.install();
        const checked = await globalThis.fetch("https://example.com/stream");
        expect(checked.body).toBeInstanceOf(ReadableStream);
        expect(checked.body).toBe(checked.body);
        expect((await checked.arrayBuffer()).byteLength).toBe(500);

        const streamed = await globalThis.fetch("https://example.com/stream");
        const reader = streamed.body!.getReader();
        const sizes: (number | undefined)[] = [];
        for (let i = 0; i < 3; i++) sizes.push((await reader.read()).value?.byteLength);
        expect(sizes).toEqual([300, 200, undefined]);

        const byob = (await globalThis.fetch("https://example.com/stream")).body!.getReader({
            mode: "byob",
        });
        const filled = await byob.read(new Uint8Array(120));
        expect(filled.value?.byteLength).toBe(120);

        expect(harness.errors).toEqual([]);
    });

    test("counts nothing twice when an XHR is sent again while it runs", () => {
        const harness = setupHarness();
        harness.observer.install();
        const xhr = new FakeXMLHttpRequest();
        xhr.open("GET", "https://example.com/stopped");
        xhr.send();
        xhr.emitProgress(100);
        xhr.open("GET", "https://example.com/next");
        xhr.send();
        xhr.dispatchEvent(new ProgressEvent("progress", { loaded: 100 }));
        xhr.emitProgress(40);
        xhr.emitProgress(140, "loadend");
        harness.observer.flush();
        expect(harness.posted).toEqual([240]);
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

    test("counts requests and re-hosts workers after an ad blocker replaced XMLHttpRequest", () => {
        const harness = setupHarness();
        const nativeSend = Object.getOwnPropertyDescriptor(FakeXMLHttpRequest.prototype, "send");
        // What uBlock Origin does on Facebook and YouTube to take ads out of responses.
        class FilteredXMLHttpRequest extends FakeXMLHttpRequest {
            override open(method: string, url: string | URL) {
                super.open(method, url);
            }

            // It also answers some requests itself, which then use no data.
            override send(body?: unknown) {
                if (body !== "blocked") super.send(body);
            }
        }
        harness.scope.XMLHttpRequest = FilteredXMLHttpRequest as unknown as typeof XMLHttpRequest;
        harness.observer.install();

        const xhr = new FilteredXMLHttpRequest();
        xhr.open("POST", "https://example.com/graphql");
        xhr.send("a".repeat(300));
        xhr.emitProgress(2_000);
        xhr.finish();
        const get = new FilteredXMLHttpRequest();
        get.open("GET", "https://example.com/graphql");
        get.send("ignored");
        get.finish();
        const blocked = new FilteredXMLHttpRequest();
        blocked.open("POST", "https://example.com/ads");
        blocked.send("blocked");
        blocked.finish();
        harness.observer.flush();
        expect(harness.reports).toEqual([{ downloaded: 2_000, uploaded: 300 }]);

        spawnBlobWorker("classic", "self.originalLoaded = true;");
        expect(FakeWorker.constructed[0]?.url).toStartWith("blob:https://example.com/wrapped-");

        harness.observer.dispose();
        expect(Object.getOwnPropertyDescriptor(FakeXMLHttpRequest.prototype, "send")).toEqual(
            nativeSend,
        );
    });

    test("re-hosts classic and module blob: workers, revokes wrapped URLs, relays usage, and keeps non-blob workers native", async () => {
        const harness = setupHarness();
        harness.observer.install();

        const { worker: classic } = spawnBlobWorker("classic", "self.originalLoaded = true;");
        const classicWrapped = FakeWorker.constructed[0]?.url as string;
        expect(classicWrapped.startsWith("blob:https://example.com/wrapped-")).toBe(true);
        expect(emitMessage(classic, { type: "TUBESIZE_WORKER_READY" }).propagationStopped).toBe(
            true,
        );
        expect(harness.revokedUrls).toEqual([classicWrapped]);
        expect(
            emitMessage(classic, { type: "TUBESIZE_WORKER_USAGE", downloaded: 4_096, uploaded: 0 })
                .propagationStopped,
        ).toBe(true);
        expect(
            emitMessage(classic, {
                type: "TUBESIZE_WORKER_USAGE",
                downloaded: Number.NaN,
                uploaded: 0,
            }).propagationStopped,
        ).toBe(true);
        expect(
            emitMessage(classic, { type: "TUBESIZE_WORKER_USAGE", downloaded: 0, uploaded: 700 })
                .propagationStopped,
        ).toBe(true);
        for (const type of ["APP_DATA", "WORKER_READY", "WORKER_USAGE"]) {
            expect(
                emitMessage(classic, { type, downloaded: 9, uploaded: 9 }).propagationStopped,
            ).toBe(false);
        }
        harness.observer.flush();
        expect(harness.posted).toEqual([4_096]);
        expect(harness.uploaded).toEqual([700]);

        const { worker: modOk } = spawnBlobWorker("mod-ok", "export const loaded = true;", {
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
        expect(emitMessage(modOk, { type: "TUBESIZE_WORKER_READY" }).propagationStopped).toBe(true);
        expect(harness.revokedUrls).toHaveLength(2);

        const { worker: modErr } = spawnBlobWorker("mod-err", "export {};");
        modErr.dispatchEvent(new Event("error"));
        expect(harness.revokedUrls).toHaveLength(3);

        FakeWorker.throwOnUrl = (url) => url.startsWith("blob:https://example.com/wrapped-");
        const { url: blockedModUrl, worker: modFallback } = spawnBlobWorker(
            "mod-csp",
            "export {};",
            {
                type: "module",
            },
        );
        expect(modFallback).toBeInstanceOf(FakeWorker);
        expect(FakeWorker.constructed.at(-1)).toEqual({
            url: blockedModUrl,
            options: { type: "module" },
        });
        expect(harness.revokedUrls).toHaveLength(4);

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

        const WorkerXhr = createWorkerXhrClass();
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
            ReadableStream,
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
            location: { origin: "https://example.com" },
            performance,
            setTimeout,
            clearTimeout,
            URL,
            TextEncoder,
            Blob,
            ArrayBuffer,
            Uint8Array,
            MessageEvent,
            ProgressEvent,
        });

        expect(fakeSelf.originalLoaded).toBe(true);
        const workerFetch = fakeSelf.fetch as (u: string) => Promise<Response>;
        await (await workerFetch("https://example.com/fixed")).arrayBuffer();
        await (await workerFetch("https://example.com/infinity")).arrayBuffer();
        await (await workerFetch("data:text/plain;base64,SGVsbG8=")).arrayBuffer();
        await (await workerFetch("chrome-extension://abcdef/script.js")).arrayBuffer();
        await workerFetch("https://example.com/live");
        liveController.enqueue(new Uint8Array(500));
        liveController.enqueue(new Uint8Array(0));
        await flushAsync();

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
            { type: "TUBESIZE_WORKER_READY" },
            { type: "TUBESIZE_WORKER_USAGE", downloaded: 700, uploaded: 0 },
            { type: "TUBESIZE_WORKER_USAGE", downloaded: 500, uploaded: 0 },
            { type: "TUBESIZE_WORKER_USAGE", downloaded: 250, uploaded: 0 },
            { type: "TUBESIZE_WORKER_USAGE", downloaded: 350, uploaded: 0 },
            { type: "TUBESIZE_WORKER_USAGE", downloaded: 0, uploaded: 5 },
            { type: "TUBESIZE_WORKER_USAGE", downloaded: 4, uploaded: 0 },
            { type: "TUBESIZE_WORKER_USAGE", downloaded: 3, uploaded: 0 },
        ]);

        harness.triggerPageHide();
        harness.triggerTick();
        harness.triggerPageHide();
        expect(harness.posted).toEqual([1_807]);
        expect(harness.uploaded).toEqual([5]);
    });
});
