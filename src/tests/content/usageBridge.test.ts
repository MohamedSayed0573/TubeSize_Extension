import { afterEach, describe, expect, jest, test } from "bun:test";

import { waitFor } from "@testing-library/dom";
import { fakeBrowser } from "@webext-core/fake-browser";

import {
    createPageUsageObserver,
    SITE_USAGE_EVENT,
} from "@/entrypoints/genericObserver.content/observer";
import { parseUsageBytes, relayUsageEvent } from "@/entrypoints/usageBridge.content";
import { onBackgroundMessage } from "@/messaging";

const cleanups: Array<() => void> = [];

afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
    fakeBrowser.reset();
});

function usageEvent(detail: unknown): Event {
    return new CustomEvent(SITE_USAGE_EVENT, { detail });
}

describe("parseUsageBytes", () => {
    test("rejects non-number, non-positive, non-finite, and over-cap details", () => {
        for (const detail of [
            null,
            undefined,
            "100",
            true,
            [],
            {},
            { type: "TUBESIZE_SITE_USAGE", bytes: 100 },
            0,
            -5,
            Number.NaN,
            Infinity,
            1e308,
            Number.MAX_SAFE_INTEGER,
            1_000_000_000_001,
        ]) {
            expect(parseUsageBytes(detail)).toBeUndefined();
        }
    });

    test("accepts positive byte counts up to the per-report byte cap", () => {
        expect(parseUsageBytes(2048)).toBe(2048);
        expect(parseUsageBytes(1_000_000_000_000)).toBe(1_000_000_000_000);
    });
});

describe("relayUsageEvent", () => {
    test("does not throw or send messages for invalid details or detail-less events", async () => {
        const addUsageHandler = jest.fn(() => ({ success: true as const, data: null }));
        cleanups.push(onBackgroundMessage("addUsage", addUsageHandler));

        expect(() => relayUsageEvent(new Event(SITE_USAGE_EVENT))).not.toThrow();
        expect(() => relayUsageEvent(usageEvent(null))).not.toThrow();
        expect(() => relayUsageEvent(usageEvent("hello"))).not.toThrow();
        expect(() => relayUsageEvent(usageEvent(1e308))).not.toThrow();
        expect(() =>
            relayUsageEvent(usageEvent({ type: "TUBESIZE_SITE_USAGE", bytes: 1024 })),
        ).not.toThrow();

        await Promise.resolve();

        expect(addUsageHandler).not.toHaveBeenCalled();
    });

    test("forwards valid usage events to the background addUsage handler", async () => {
        const usageReceived: unknown[] = [];
        cleanups.push(
            onBackgroundMessage("addUsage", ({ data }) => {
                usageReceived.push(data);
                return { success: true, data: null };
            }),
        );

        relayUsageEvent(usageEvent(512));

        await waitFor(() => {
            expect(usageReceived).toEqual([{ bytes: 512 }]);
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
        const observer = createPageUsageObserver();
        observer.install();
        cleanups.push(() => observer.dispose());

        await (await globalThis.fetch("https://example.com/stream")).arrayBuffer();
        await jest.advanceTimersByTimeAsync(0);

        window.dispatchEvent(new Event("pagehide"));
        // No await: the bridge must already have handled the flush when pagehide returns.
        expect(relay).toHaveBeenCalledTimes(1);

        await jest.advanceTimersByTimeAsync(0);
        expect(usageReceived).toEqual([{ bytes: 4_096 }]);
    });
});
