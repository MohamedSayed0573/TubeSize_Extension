import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";

import { fakeBrowser } from "@webext-core/fake-browser";

import {
    CANCELLED_DOWNLOAD_EVENT,
    createPageUsageObserver,
    SITE_USAGE_EVENT,
} from "@/entrypoints/genericObserver.content/observer";
import {
    parseTraffic,
    relayCancelledDownload,
    relayUsageEvent,
    reportPageDownload,
} from "@/entrypoints/usageBridge.content";
import { onBackgroundMessage } from "@/messaging";

import { waitFor } from "../waitFor";

const cleanups: Array<() => void> = [];

afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
    fakeBrowser.reset();
});

function usageEvent(detail: unknown): Event {
    return new CustomEvent(SITE_USAGE_EVENT, { detail });
}

describe("parseTraffic", () => {
    test("rejects details that are not two byte counts with at least one above zero", () => {
        for (const detail of [
            null,
            undefined,
            "100",
            true,
            [],
            {},
            { type: "TUBESIZE_SITE_USAGE", bytes: 100 },
            100,
            { downloaded: 100 },
            { downloaded: "100", uploaded: 0 },
            { downloaded: 0, uploaded: 0 },
            { downloaded: -5, uploaded: 10 },
            { downloaded: 10, uploaded: Number.NaN },
            { downloaded: Infinity, uploaded: 0 },
        ]) {
            expect(parseTraffic(detail)).toBeUndefined();
        }
    });

    test("keeps only the two byte counts", () => {
        expect(parseTraffic({ downloaded: 2048, uploaded: 0, url: "https://a.example" })).toEqual({
            downloaded: 2048,
            uploaded: 0,
        });
        expect(parseTraffic({ downloaded: 0, uploaded: 512 })).toEqual({
            downloaded: 0,
            uploaded: 512,
        });
    });
});

describe("relayUsageEvent", () => {
    test("does not throw or send messages for invalid details or detail-less events", async () => {
        const addUsageHandler = jest.fn(() => ({ success: true as const, data: null }));
        cleanups.push(onBackgroundMessage("addUsage", addUsageHandler));

        expect(() => relayUsageEvent(new Event(SITE_USAGE_EVENT))).not.toThrow();
        expect(() => relayUsageEvent(usageEvent(null))).not.toThrow();
        expect(() => relayUsageEvent(usageEvent("hello"))).not.toThrow();
        expect(() =>
            relayUsageEvent(usageEvent({ downloaded: Infinity, uploaded: 0 })),
        ).not.toThrow();
        expect(() =>
            relayUsageEvent(usageEvent({ type: "TUBESIZE_SITE_USAGE", bytes: 1024 })),
        ).not.toThrow();

        await Promise.resolve();

        expect(addUsageHandler).not.toHaveBeenCalled();
    });

    test("forwards both directions to the background in one addUsage message", async () => {
        const usageReceived: unknown[] = [];
        cleanups.push(
            onBackgroundMessage("addUsage", ({ data }) => {
                usageReceived.push(data);
                return { success: true, data: null };
            }),
        );

        relayUsageEvent(usageEvent({ downloaded: 512, uploaded: 128 }));

        await waitFor(() => {
            expect(usageReceived).toEqual([{ downloaded: 512, uploaded: 128 }]);
        });
    });

    test("relays the observer's pagehide flush within the pagehide dispatch", async () => {
        const usageReceived: unknown[] = [];
        cleanups.push(
            onBackgroundMessage("addUsage", ({ data }) => {
                usageReceived.push(data);
                return { success: true, data: null };
            }),
        );

        const relay = jest.fn(relayUsageEvent);
        window.addEventListener(SITE_USAGE_EVENT, relay);
        cleanups.push(() => window.removeEventListener(SITE_USAGE_EVENT, relay));

        const origFetch = globalThis.fetch;
        globalThis.fetch = (async () =>
            new Response(
                new ReadableStream<Uint8Array>({
                    start(controller) {
                        controller.enqueue(new Uint8Array(4_096));
                        controller.close();
                    },
                }),
            )) as unknown as typeof fetch;
        cleanups.push(() => {
            globalThis.fetch = origFetch;
        });

        jest.useFakeTimers();
        const observer = createPageUsageObserver({ countUploads: true });
        observer.install();
        cleanups.push(() => observer.dispose());

        await (await globalThis.fetch("https://example.com/stream")).arrayBuffer();
        await jest.advanceTimersByTimeAsync(0);

        window.dispatchEvent(new Event("pagehide"));
        expect(relay).toHaveBeenCalledTimes(1);

        await jest.advanceTimersByTimeAsync(0);
        expect(usageReceived).toEqual([{ downloaded: 4_096, uploaded: 0 }]);
    });
});

describe("relayCancelledDownload", () => {
    test("forwards a stopped download and drops anything else", async () => {
        const reported: unknown[] = [];
        cleanups.push(
            onBackgroundMessage("addCancelledDownload", ({ data }) => {
                reported.push(data);
                return { success: true, data: null };
            }),
        );
        const url = "https://cdn.example.com/video";
        for (const detail of [
            null,
            "text",
            { url },
            { url, bytes: 0 },
            { url, bytes: -1 },
            { url: 1, bytes: 5 },
            { url, bytes: 500, other: true },
        ]) {
            relayCancelledDownload(new CustomEvent(CANCELLED_DOWNLOAD_EVENT, { detail }));
        }
        await waitFor(() => {
            expect(reported).toEqual([{ url, bytes: 500 }]);
        });
    });
});

describe("reportPageDownload", () => {
    class FakeNavigationTiming {
        name = "https://example.com/";
        encodedBodySize = 0;
        decodedBodySize = 0;
        transferSize = 0;
        workerStart = 0;
    }

    test("reports the page's size only when it is the size that was downloaded", async () => {
        const reported: unknown[] = [];
        cleanups.push(
            onBackgroundMessage("addPageDownload", ({ data }) => {
                reported.push(data);
                return { success: true, data: null };
            }),
        );
        const realTiming = globalThis.PerformanceNavigationTiming;
        globalThis.PerformanceNavigationTiming =
            FakeNavigationTiming as unknown as typeof PerformanceNavigationTiming;
        const entries = spyOn(performance, "getEntriesByType");
        cleanups.push(() => {
            globalThis.PerformanceNavigationTiming = realTiming;
            entries.mockRestore();
        });
        const load = (
            encodedBodySize: number,
            transferSize: number,
            { decodedBodySize = 50_000, workerStart = 0 } = {},
        ) => {
            const page = Object.assign(new FakeNavigationTiming(), {
                encodedBodySize,
                decodedBodySize,
                transferSize,
                workerStart,
            });
            entries.mockReturnValue([page as unknown as PerformanceEntry]);
            reportPageDownload();
        };

        load(5000, 0); // from the cache
        load(5000, 300); // the server said the cached copy is still good
        load(0, 300); // empty
        entries.mockReturnValue([]);
        reportPageDownload();
        load(50_000, 50_300, { workerStart: 1 }); // a service worker hides the downloaded size
        load(7000, 7300);
        load(8000, 8300, { workerStart: 1 }); // the service worker left the page to the browser
        load(9000, 9300, { decodedBodySize: 9000 }); // not compressed

        await waitFor(() => {
            expect(reported).toEqual(
                [7000, 8000, 9000].map((bytes) => ({ url: "https://example.com/", bytes })),
            );
        });
    });
});
