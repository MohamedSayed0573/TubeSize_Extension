import { afterEach } from "bun:test";

import { toOrigin } from "@lib/domain";
import { fakeBrowser } from "@webext-core/fake-browser";

import { clearDatabaseData } from "@/db";
import type { CompletedRequestDetails } from "@/entrypoints/background/usageTracker";

export function origin(url: string) {
    const parsed = toOrigin(url);
    if (!parsed) throw new Error(`Invalid test origin: ${url}`);
    return parsed;
}

export function makeDetails(
    overrides: Partial<CompletedRequestDetails> = {},
): CompletedRequestDetails {
    return {
        documentLifecycle: "active",
        frameId: 0,
        frameType: "outermost_frame",
        method: "GET",
        parentFrameId: -1,
        requestId: "req-1",
        tabId: 1,
        timeStamp: 1_700_000_000_000,
        type: "script",
        url: "https://example.com/asset.js",
        fromCache: false,
        statusCode: 200,
        statusLine: "HTTP/1.1 200 OK",
        ...overrides,
    };
}

export function setupUsageTrackerHarness() {
    const cleanups: Array<() => void> = [];

    afterEach(async () => {
        while (cleanups.length > 0) cleanups.pop()?.();
        fakeBrowser.reset();
        await clearDatabaseData();
    });

    return { cleanups };
}
