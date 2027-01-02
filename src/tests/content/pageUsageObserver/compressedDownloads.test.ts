import { describe, expect, jest, test } from "bun:test";

import {
    FakeXMLHttpRequest,
    flushAsync,
    makeStreamResponse,
    setupPageUsageObserverHarness,
} from "./helpers";

const { cleanups, setupHarness } = setupPageUsageObserverHarness();

const URL_A = "https://example.com/api";
const GZIP = { "content-encoding": "gzip" };

class FakePerformanceObserver {
    static active: FakePerformanceObserver | undefined;
    readonly callback: (list: { getEntries: () => unknown[] }) => void;

    constructor(callback: FakePerformanceObserver["callback"]) {
        this.callback = callback;
    }

    observe() {
        FakePerformanceObserver.active = this;
    }

    disconnect() {
        FakePerformanceObserver.active = undefined;
    }
}

/** The browser's record of a finished response. */
function record(encodedBodySize: number, decodedBodySize: number, overrides: object = {}) {
    const entry = {
        entryType: "resource",
        initiatorType: "fetch",
        encodedBodySize,
        decodedBodySize,
        transferSize: encodedBodySize + 300,
        requestStart: 1,
        ...overrides,
    };
    FakePerformanceObserver.active?.callback({ getEntries: () => [entry] });
}

function setup(baseFetch?: () => Promise<Response>) {
    const saved = globalThis.PerformanceObserver;
    globalThis.PerformanceObserver =
        FakePerformanceObserver as unknown as typeof PerformanceObserver;
    cleanups.push(() => {
        globalThis.PerformanceObserver = saved;
    });
    const harness = setupHarness(baseFetch ?? (async () => makeStreamResponse([6000, 4000], GZIP)));
    harness.observer.install();
    const takeBytes = () => {
        harness.observer.flush();
        return harness.posted.splice(0).reduce((sum, bytes) => sum + bytes, 0);
    };
    return { ...harness, takeBytes };
}

async function fetchAll() {
    await (await globalThis.fetch(URL_A)).arrayBuffer();
    await flushAsync();
}

describe("compressed downloads", () => {
    test("count at their downloaded size, whether the browser's record comes after or before", async () => {
        const { takeBytes } = setup();
        await fetchAll();
        expect(takeBytes()).toBe(0);
        record(2500, 10_000);
        expect(takeBytes()).toBe(2500);

        record(2600, 10_000);
        await fetchAll();
        expect(takeBytes()).toBe(2600);
    });

    test("are told apart by size when several finish together", async () => {
        const sizes = [5000, 9000];
        const { takeBytes } = setup(async () => makeStreamResponse([sizes.shift() ?? 0], GZIP));
        await Promise.all([fetchAll(), fetchAll()]);
        record(700, 9000);
        expect(takeBytes()).toBe(700);
        record(400, 5000);
        expect(takeBytes()).toBe(400);
    });

    test("count as read when the browser gives no size", async () => {
        const { takeBytes } = setup();
        await fetchAll();
        record(0, 0, { transferSize: 0, requestStart: 0 });
        jest.advanceTimersByTime(1000);
        expect(takeBytes()).toBe(10_000);
        record(2500, 10_000);
        expect(takeBytes()).toBe(0);
    });

    test("count nothing from the cache, but still count another site's hidden transfer", async () => {
        const { takeBytes } = setup();
        await fetchAll();
        record(2500, 10_000, { transferSize: 0 });
        jest.advanceTimersByTime(1000);
        expect(takeBytes()).toBe(0);

        await fetchAll();
        record(2500, 10_000, { transferSize: 0, requestStart: 0 });
        expect(takeBytes()).toBe(2500);
    });

    test("count while they arrive once a response has stayed open for long", async () => {
        let controller!: ReadableStreamDefaultController<Uint8Array>;
        const body = new ReadableStream<Uint8Array>({
            start(c) {
                controller = c;
            },
        });
        const { takeBytes } = setup(async () => new Response(body, { headers: GZIP }));
        const now = jest.spyOn(performance, "now").mockReturnValue(0);
        cleanups.push(() => now.mockRestore());
        await globalThis.fetch(URL_A);
        controller.enqueue(new Uint8Array(100));
        await flushAsync();
        expect(takeBytes()).toBe(0);
        now.mockReturnValue(30_000);
        controller.enqueue(new Uint8Array(50));
        await flushAsync();
        expect(takeBytes()).toBe(150);
    });

    test("leave other responses counted as they arrive", async () => {
        const { takeBytes } = setup(async () => makeStreamResponse([6000]));
        await fetchAll();
        expect(takeBytes()).toBe(6000);
    });

    test("through XMLHttpRequest count once, in unpacked or in Firefox's compressed progress", () => {
        const { takeBytes } = setup();
        for (const loaded of [10_000, 2500]) {
            const xhr = new FakeXMLHttpRequest();
            xhr.open("GET", URL_A);
            xhr.setResponseHeader("Content-Encoding", "gzip");
            xhr.send();
            xhr.emitProgress(loaded / 2);
            xhr.emitProgress(loaded, "loadend");
            expect(takeBytes()).toBe(0);
            record(2500, 10_000, { initiatorType: "xmlhttprequest" });
            expect(takeBytes()).toBe(2500);
        }
    });
});
