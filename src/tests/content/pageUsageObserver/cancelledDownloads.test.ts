import { describe, expect, test } from "bun:test";

import type { PageDownload } from "@app-types/types";

import { CANCELLED_DOWNLOAD_EVENT } from "@/entrypoints/genericObserver.content/observer";

import { NativeResponse } from "../../happyDom";
import {
    emitMessage,
    FakeXMLHttpRequest,
    type FakeWorker,
    flushAsync,
    setupPageUsageObserverHarness,
} from "./helpers";

const { cleanups, setupHarness } = setupPageUsageObserverHarness();

const URL_A = "https://cdn.example.com/video";

/** A response of 1,000 bytes, of which 400 arrive in chunks of 100. */
function setup(headers: Record<string, string> = { "content-length": "1000" }) {
    let source!: ReadableStreamDefaultController<Uint8Array>;
    const harness = setupHarness(async () => {
        const response = new NativeResponse(
            new ReadableStream<Uint8Array>({
                start(controller) {
                    source = controller;
                    for (let i = 0; i < 4; i++) controller.enqueue(new Uint8Array(100));
                },
            }),
            { headers },
        );
        Object.defineProperty(response, "url", { value: URL_A });
        return response;
    });
    harness.observer.install();
    const cancelled: PageDownload[] = [];
    const onCancelled = (event: Event) =>
        cancelled.push((event as CustomEvent<PageDownload>).detail);
    window.addEventListener(CANCELLED_DOWNLOAD_EVENT, onCancelled);
    cleanups.push(() => window.removeEventListener(CANCELLED_DOWNLOAD_EVENT, onCancelled));

    return { ...harness, cancelled, getSource: () => source };
}

async function readTwice() {
    const reader = (await globalThis.fetch(URL_A)).body!.getReader();
    await reader.read();
    await reader.read();
    return reader;
}

describe("downloads that a page stops", () => {
    test("report what was read once when the page cancels, and not as usage", async () => {
        const { observer, cancelled, posted } = setup();
        const reader = await readTwice();
        await reader.cancel();
        await reader.cancel();
        observer.flush();
        expect(cancelled).toEqual([{ url: URL_A, bytes: 200 }]);
        expect(posted).toEqual([]);
    });

    test("report when the page aborts, even if it never reads again", async () => {
        const { cancelled, getSource } = setup();
        await readTwice();
        getSource().error(new DOMException("Aborted", "AbortError"));
        await flushAsync();
        expect(cancelled).toEqual([{ url: URL_A, bytes: 200 }]);
    });

    test.each([
        ["says so", { "content-length": "1000", "content-encoding": "gzip" }],
        ["gives more than its stated size", { "content-length": "150" }],
    ])("report nothing when the response is compressed and %s", async (_, headers) => {
        const { cancelled } = setup(headers);
        await (await readTwice()).cancel();

        const xhr = new FakeXMLHttpRequest();
        xhr.open("GET", URL_A);
        for (const [name, value] of Object.entries(headers)) xhr.setResponseHeader(name, value);
        xhr.send();
        xhr.emitProgress(600);
        xhr.emitProgress(0, "loadend");
        expect(cancelled).toEqual([]);
    });

    test("report nothing when the page cancels a reader that has read everything", async () => {
        const { cancelled, getSource } = setup();
        const reader = await readTwice();
        getSource().close();
        while (!(await reader.read()).done);
        await reader.cancel();
        expect(cancelled).toEqual([]);
    });

    test("report all that was read when the page lets go of a reader while it waits", async () => {
        const { cancelled, getSource } = setup();
        const { body } = await globalThis.fetch(URL_A);
        const first = body!.getReader();
        for (let i = 0; i < 4; i++) await first.read();
        const pending = first.read().catch((err: unknown) => err);
        first.releaseLock();
        expect(await pending).toBeInstanceOf(TypeError);
        const second = body!.getReader();
        await first.cancel().catch(() => undefined);
        getSource().enqueue(new Uint8Array(100));
        await second.read();
        await second.cancel();
        expect(cancelled).toEqual([{ url: URL_A, bytes: 500 }]);
    });

    test("report nothing when the page only hands the reader on or finishes reading", async () => {
        const { cancelled, getSource } = setup();
        const reader = await readTwice();
        reader.releaseLock();
        await flushAsync();

        const response = await globalThis.fetch(URL_A);
        getSource().close();
        expect((await response.arrayBuffer()).byteLength).toBe(400);
        expect(cancelled).toEqual([]);
    });

    test("report the last progress of a stopped XMLHttpRequest, but not of a finished one", () => {
        const { cancelled } = setup();
        for (const lastLoaded of [0, 1000]) {
            const xhr = new FakeXMLHttpRequest();
            xhr.open("GET", URL_A);
            xhr.setResponseHeader("Content-Length", "1000");
            xhr.send();
            xhr.emitProgress(300);
            xhr.emitProgress(600);
            xhr.emitProgress(lastLoaded, "loadend");
        }
        expect(cancelled).toEqual([{ url: URL_A, bytes: 600 }]);
    });

    test("report an XMLHttpRequest that the page stops by opening it again", () => {
        const { cancelled } = setup();
        const xhr = new FakeXMLHttpRequest();
        xhr.open("GET", URL_A);
        xhr.setResponseHeader("Content-Length", "1000");
        xhr.send();
        xhr.emitProgress(600);
        xhr.open("GET", URL_A);
        xhr.open("GET", URL_A);
        expect(cancelled).toEqual([{ url: URL_A, bytes: 600 }]);
    });

    test("are passed on from blob: workers without the page seeing it", () => {
        const { cancelled } = setup();
        const blobUrl = "blob:https://example.com/player";
        FakeXMLHttpRequest.sources.set(blobUrl, { status: 200, responseText: "1;" });
        const worker = new globalThis.Worker(blobUrl) as unknown as FakeWorker;
        const message = { type: "TUBESIZE_WORKER_CANCELLED", url: URL_A, bytes: 700 };
        expect(emitMessage(worker, message).propagationStopped).toBe(true);
        expect(cancelled).toEqual([{ url: URL_A, bytes: 700 }]);
    });
});
