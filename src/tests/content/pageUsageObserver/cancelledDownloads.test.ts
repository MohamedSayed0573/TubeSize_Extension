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

    test("never report more than the server said it would send", async () => {
        const { cancelled } = setup({
            "content-length": "150",
            "content-encoding": "gzip",
        });
        await (await readTwice()).cancel();
        expect(cancelled).toEqual([{ url: URL_A, bytes: 150 }]);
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
