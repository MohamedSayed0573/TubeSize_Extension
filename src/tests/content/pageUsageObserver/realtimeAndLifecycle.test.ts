import { describe, expect, jest, test } from "bun:test";
import vm from "node:vm";

import {
    BrowserRequest,
    FakeRTCPeerConnection,
    FakeWebSocket,
    FakeWorker,
    FakeXMLHttpRequest,
    emitMessage,
    flushAsync,
    makeStreamResponse,
    readProp,
    rtcStats,
    setupPageUsageObserverHarness,
} from "./helpers";

const { cleanups, setupHarness } = setupPageUsageObserverHarness();

describe("createPageUsageObserver realtime and lifecycle", () => {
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
            expect(harness.uploaded.at(-1)).toBe(expectedBytes);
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
        expect(harness.posted).toEqual([2 + 3]);
        expect(harness.uploaded).toEqual([5 + 2 + 3]);

        ws.emitClose();
        emitMessage(ws, "after-close");
        harness.observer.flush();
        expect(harness.posted).toEqual([5]);
        expect(harness.uploaded).toEqual([10]);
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
        expect(harness.posted).toEqual([300, 1_000]);
        expect(harness.uploaded).toEqual([500]);

        pc.nextStats = rtcStats(
            { id: "t1", type: "transport", bytesReceived: 1_800, bytesSent: 900 },
            { id: "cp1", type: "candidate-pair", bytesReceived: 5_000, bytesSent: 5_000 },
        );
        harness.triggerVisibilityChange("hidden");
        await flushAsync();
        expect(harness.posted).toEqual([300, 1_000, 800]);
        expect(harness.uploaded).toEqual([500, 400]);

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
        expect(harness.posted).toEqual([300, 1_000, 800, 200]);
        expect(harness.uploaded).toEqual([500, 400, 100]);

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
        expect(harness.posted).toEqual([500]);
        expect(harness.uploaded).toEqual([250]);

        pcPair.nextStats = rtcStats({
            id: "cp1",
            type: "candidate-pair",
            bytesReceived: 400,
            bytesSent: Number.POSITIVE_INFINITY,
        });
        harness.triggerTick();
        await flushAsync();
        expect(harness.posted).toEqual([500]);
        expect(harness.uploaded).toEqual([250]);

        pcPair.nextStats = rtcStats(
            { id: "cp1", type: "candidate-pair", bytesReceived: 500, bytesSent: 250 },
            { id: "cp2", type: "candidate-pair", bytesReceived: 300, bytesSent: 150 },
        );
        pcPair.emitConnectionState("closed");
        await flushAsync();
        harness.observer.flush();
        expect(harness.posted).toEqual([500, 300]);
        expect(harness.uploaded).toEqual([250, 150]);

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
        expect(harness.posted).toEqual([500, 300, 700]);
        expect(harness.uploaded).toEqual([250, 150, 350]);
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
        const baseXhrOpen = readProp(FakeXMLHttpRequest.prototype, "open");
        const baseClone = readProp(BrowserRequest.prototype, "clone");
        const baseWsSend = readProp(FakeWebSocket.prototype, "send");
        const baseRtcClose = readProp(FakeRTCPeerConnection.prototype, "close");
        const removeWindowSpy = jest.spyOn(window, "removeEventListener");
        cleanups.push(() => {
            removeWindowSpy.mockRestore();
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

        expect(jest.getTimerCount()).toBe(0);
        expect(removeWindowSpy).toHaveBeenCalledWith("pagehide", expect.any(Function));
        expect(removeWindowSpy).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
        expect(globalThis.fetch).toBe(baseFetch as unknown as typeof fetch);
        expect(readProp(FakeXMLHttpRequest.prototype, "send")).toBe(baseXhrSend);
        expect(readProp(FakeXMLHttpRequest.prototype, "open")).toBe(baseXhrOpen);
        expect(globalThis.Request).toBe(BrowserRequest);
        expect(readProp(BrowserRequest.prototype, "clone")).toBe(baseClone);
        expect(readProp(Navigator.prototype, "sendBeacon")).toBe(harness.baseSendBeacon);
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
        expect(
            emitMessage(worker, { type: "TUBESIZE_WORKER_USAGE", bytes: 3_000 }).propagationStopped,
        ).toBe(false);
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

        await firstRes.body?.cancel();
        expect(firstStreamCanceled).toBe(true);
    });
});
