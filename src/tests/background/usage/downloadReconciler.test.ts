import { describe, expect, test } from "bun:test";

import {
    createDownloadDedupIndex,
    reconcileDownloads,
} from "@/entrypoints/background/usage/downloadReconciler";

import { makeDownloadItem, origin } from "./helpers";

describe("downloadReconciler", () => {
    test("keeps active URLs tracked when an in_progress download is paused", () => {
        const pausedItem = makeDownloadItem({
            id: 7,
            url: "https://files.example.com/archive.zip",
            finalUrl: "https://files.example.com/archive.zip",
            state: "in_progress",
            paused: true,
            bytesReceived: 50_000,
        });

        const result = reconcileDownloads({
            items: [pausedItem],
            removedIds: [],
            checkpoints: new Map([
                [7, { id: 7, startTime: pausedItem.startTime, bytesReceived: 20_000 }],
            ]),
            pendingCreateIds: new Set(),
            unchargedIds: new Set(),
            trackingEnabled: true,
            baselineIfNew: "received",
        });

        expect(result.batch.usage).toEqual({ [origin("https://files.example.com")]: 30_000 });
        expect(result.updates).toEqual([
            {
                kind: "update",
                id: 7,
                checkpoint: { id: 7, startTime: pausedItem.startTime, bytesReceived: 50_000 },
                polling: false,
                urlAction: "track",
                urls: ["https://files.example.com/archive.zip"],
            },
        ]);
    });

    test("dedup index matches active URLs and expires finished URLs after TTL", () => {
        let now = 1_000;
        const dedup = createDownloadDedupIndex({ ttlMs: 2_000, now: () => now });

        dedup.addUrls(1, ["https://files.example.com/a.bin"]);
        expect(
            dedup.matchRequest({ type: "main_frame", url: "https://files.example.com/a.bin" }),
        ).toBe(true);

        dedup.addUrls(2, ["https://files.example.com/b.bin"]);
        dedup.markFinished(2);

        now = 2_500;
        expect(dedup.matchRequest({ type: "other", url: "https://files.example.com/b.bin" })).toBe(
            true,
        );
        // Consumed once
        expect(dedup.matchRequest({ type: "other", url: "https://files.example.com/b.bin" })).toBe(
            false,
        );

        dedup.addUrls(3, ["https://files.example.com/c.bin"]);
        dedup.markFinished(3);
        now = 5_000;
        expect(
            dedup.matchRequest({ type: "main_frame", url: "https://files.example.com/c.bin" }),
        ).toBe(false);
    });
});
