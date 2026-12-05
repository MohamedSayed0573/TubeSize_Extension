import { describe, expect, jest, test } from "bun:test";

import {
    evaluateTrackingPolicy,
    parseExcludedSite,
    type TrackingPolicy,
} from "@lib/trackingPolicy";
import { fakeBrowser } from "@webext-core/fake-browser";

import { getAllSiteUsage, getAllWatchHistory, getDownloadCheckpoints } from "@/db";
import { DOWNLOAD_POLL_INTERVAL_MS } from "@/entrypoints/background/usage";

import {
    DEFAULT_TIME_ISO,
    flushMicrotasks,
    makeDownloadItem,
    origin,
    setupUsageHarness,
    startDownloadTracker,
    triggerCompletedRequest,
} from "./helpers";

const { cleanups } = setupUsageHarness({ fakeTimers: true });

describe("download origin resolution and lifecycle", () => {
    test("prefers web referrer, then finalUrl, then url, and skips blob, data, and extension URLs without touching dedup", async () => {
        const { controller, tracker } = startDownloadTracker(cleanups);
        await tracker.whenDownloadsIdle();

        const tab = await fakeBrowser.tabs.create({ url: "https://example.com/page" });

        controller.emitCreated(
            makeDownloadItem({
                id: 1,
                referrer: "https://app.example.com/releases/v1",
                finalUrl: "https://cdn.example.net/files/app.zip",
                url: "https://downloads.example.org/redirect",
                bytesReceived: 1_000,
                state: "complete",
            }),
        );
        controller.emitCreated(
            makeDownloadItem({
                id: 2,
                referrer: "",
                finalUrl: "https://cdn.example.net/files/app.zip",
                url: "https://downloads.example.org/redirect",
                bytesReceived: 2_000,
                state: "complete",
            }),
        );
        controller.emitCreated(
            makeDownloadItem({
                id: 3,
                referrer: "",
                finalUrl: "",
                url: "https://downloads.example.org/app.zip",
                bytesReceived: 3_000,
                state: "complete",
            }),
        );

        controller.emitCreated(
            makeDownloadItem({
                id: 4,
                referrer: "https://example.com/export",
                finalUrl: "blob:https://example.com/1234",
                url: "blob:https://example.com/1234",
                bytesReceived: 12_000,
            }),
        );
        controller.emitCreated(
            makeDownloadItem({
                id: 5,
                referrer: "https://example.com/export",
                finalUrl: "data:text/plain;base64,SGVsbG8=",
                url: "data:text/plain;base64,SGVsbG8=",
                bytesReceived: 12_000,
            }),
        );
        controller.emitCreated(
            makeDownloadItem({
                id: 6,
                referrer: "chrome-extension://abcdef/dashboard.html",
                finalUrl: "https://example.com/report.pdf",
                url: "https://example.com/report.pdf",
                bytesReceived: 12_000,
            }),
        );
        controller.emitCreated(
            makeDownloadItem({
                id: 7,
                referrer: "",
                finalUrl: "moz-extension://1234/export.json",
                url: "moz-extension://1234/export.json",
                bytesReceived: 12_000,
            }),
        );
        await tracker.whenDownloadsIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://app.example.com")]: 1_000,
            [origin("https://cdn.example.net")]: 2_000,
            [origin("https://downloads.example.org")]: 3_000,
        });

        triggerCompletedRequest("8000", {
            tabId: tab.id,
            type: "main_frame",
            url: "https://example.com/report.pdf",
        });
        await flushMicrotasks();
        await tracker.flush();

        expect((await getAllSiteUsage())[0]?.usage[origin("https://example.com")]).toBe(8_000);
    });

    test("records incremental deltas via polling, updates badge, skips watchHistory, and stops when complete", async () => {
        const { controller, tracker } = startDownloadTracker(cleanups);
        await tracker.whenDownloadsIdle();

        controller.emitCreated(
            makeDownloadItem({
                id: 1,
                referrer: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                url: "https://cdn.example.com/archive.zip",
                finalUrl: "https://cdn.example.com/archive.zip",
                bytesReceived: 10_000,
            }),
        );
        await tracker.whenDownloadsIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://www.youtube.com")]: 10_000,
        });
        expect(await getAllWatchHistory()).toEqual([]);

        controller.updateItem(1, { bytesReceived: 35_000 });
        await jest.advanceTimersByTimeAsync(DOWNLOAD_POLL_INTERVAL_MS);
        await tracker.whenDownloadsIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://www.youtube.com")]: 35_000,
        });
        expect(await fakeBrowser.action.getBadgeText({})).toBe("35K");

        controller.updateItem(1, { bytesReceived: 50_000, state: "complete" });
        controller.emitChanged({
            id: 1,
            state: { previous: "in_progress", current: "complete" },
        });
        await tracker.whenDownloadsIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://www.youtube.com")]: 50_000,
        });
        expect(await getDownloadCheckpoints()).toEqual([]);
        expect(await getAllWatchHistory()).toEqual([]);
    });

    test("retains partial bytes on non-resumable interrupt and removes checkpoint", async () => {
        const { controller, tracker } = startDownloadTracker(cleanups);
        await tracker.whenDownloadsIdle();

        controller.emitCreated(
            makeDownloadItem({
                id: 3,
                url: "https://files.example.com/video.iso",
                finalUrl: "https://files.example.com/video.iso",
                bytesReceived: 15_000,
            }),
        );
        await tracker.whenDownloadsIdle();

        controller.updateItem(3, {
            bytesReceived: 22_000,
            state: "interrupted",
            canResume: false,
        });
        controller.emitChanged({
            id: 3,
            state: { previous: "in_progress", current: "interrupted" },
        });
        await tracker.whenDownloadsIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 22_000,
        });
        expect(await getDownloadCheckpoints()).toEqual([]);
    });

    test("keeps checkpoint without polling for resumable interrupt and counts only new bytes on resume", async () => {
        const { controller, tracker } = startDownloadTracker(cleanups);
        await tracker.whenDownloadsIdle();

        controller.emitCreated(
            makeDownloadItem({
                id: 4,
                url: "https://files.example.com/game.bin",
                finalUrl: "https://files.example.com/game.bin",
                bytesReceived: 40_000,
                canResume: true,
            }),
        );
        await tracker.whenDownloadsIdle();

        controller.updateItem(4, {
            bytesReceived: 60_000,
            state: "interrupted",
            canResume: true,
        });
        controller.emitChanged({
            id: 4,
            state: { previous: "in_progress", current: "interrupted" },
        });
        await tracker.whenDownloadsIdle();

        expect(await getDownloadCheckpoints()).toEqual([
            { id: 4, startTime: DEFAULT_TIME_ISO, bytesReceived: 60_000 },
        ]);

        controller.updateItem(4, { bytesReceived: 95_000, state: "in_progress" });
        controller.emitChanged({
            id: 4,
            state: { previous: "interrupted", current: "in_progress" },
        });
        await tracker.whenDownloadsIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 95_000,
        });

        controller.updateItem(4, { bytesReceived: 100_000, state: "complete" });
        controller.emitChanged({
            id: 4,
            state: { previous: "in_progress", current: "complete" },
        });
        await tracker.whenDownloadsIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 100_000,
        });
        expect(await getDownloadCheckpoints()).toEqual([]);
    });

    test("counts restarted bytes from zero when bytesReceived drops on non-Range resume", async () => {
        const { controller, tracker } = startDownloadTracker(cleanups);
        await tracker.whenDownloadsIdle();

        controller.emitCreated(
            makeDownloadItem({
                id: 5,
                url: "https://files.example.com/no-range.bin",
                finalUrl: "https://files.example.com/no-range.bin",
                bytesReceived: 50_000,
                canResume: true,
            }),
        );
        await tracker.whenDownloadsIdle();

        controller.updateItem(5, { state: "interrupted", canResume: true });
        controller.emitChanged({
            id: 5,
            state: { previous: "in_progress", current: "interrupted" },
        });
        await tracker.whenDownloadsIdle();

        controller.updateItem(5, { bytesReceived: 12_000, state: "in_progress" });
        controller.emitChanged({
            id: 5,
            state: { previous: "interrupted", current: "in_progress" },
        });
        await tracker.whenDownloadsIdle();

        controller.updateItem(5, { bytesReceived: 50_000, state: "complete" });
        controller.emitChanged({
            id: 5,
            state: { previous: "in_progress", current: "complete" },
        });
        await tracker.whenDownloadsIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 100_000,
        });
    });

    test("stops polling while paused, resumes on unpause, and cleans up on erased", async () => {
        const { controller, tracker } = startDownloadTracker(cleanups);
        await tracker.whenDownloadsIdle();

        controller.emitCreated(
            makeDownloadItem({
                id: 6,
                url: "https://files.example.com/paused.zip",
                finalUrl: "https://files.example.com/paused.zip",
                bytesReceived: 10_000,
            }),
        );
        await tracker.whenDownloadsIdle();

        controller.updateItem(6, { paused: true, bytesReceived: 14_000 });
        controller.emitChanged({ id: 6, paused: { previous: false, current: true } });
        await tracker.whenDownloadsIdle();

        expect(await getDownloadCheckpoints()).toEqual([
            { id: 6, startTime: DEFAULT_TIME_ISO, bytesReceived: 14_000 },
        ]);

        controller.updateItem(6, { paused: false, bytesReceived: 20_000 });
        controller.emitChanged({ id: 6, paused: { previous: true, current: false } });
        await tracker.whenDownloadsIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 20_000,
        });

        controller.emitErased(6);
        await tracker.whenDownloadsIdle();

        expect(await getDownloadCheckpoints()).toEqual([]);
    });

    test("skips usage deltas when paused or excluded while advancing checkpoints so resume never back-charges", async () => {
        let policyState: TrackingPolicy = {
            trackingEnabled: false,
            excludedSites: [parseExcludedSite("excluded.example")!],
        };
        const trackingPolicy = {
            ensureLoaded: async () => policyState,
            evaluate: (urlOrOrigin: string) => evaluateTrackingPolicy(policyState, urlOrOrigin),
        };

        const { controller, tracker } = startDownloadTracker(cleanups, {
            deps: { trackingPolicy },
        });
        await tracker.whenDownloadsIdle();

        controller.emitCreated(
            makeDownloadItem({
                id: 80,
                url: "https://files.example.com/archive.tar.gz",
                finalUrl: "https://files.example.com/archive.tar.gz",
                bytesReceived: 20_000,
                state: "in_progress",
            }),
        );
        await tracker.whenDownloadsIdle();

        expect(await getAllSiteUsage()).toEqual([]);
        expect(await getDownloadCheckpoints()).toEqual([
            { id: 80, startTime: DEFAULT_TIME_ISO, bytesReceived: 20_000 },
        ]);

        policyState = { ...policyState, trackingEnabled: true };
        controller.updateItem(80, { bytesReceived: 35_000, state: "complete" });
        controller.emitChanged({
            id: 80,
            state: { previous: "in_progress", current: "complete" },
        });
        await tracker.whenDownloadsIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 15_000,
        });

        controller.emitCreated(
            makeDownloadItem({
                id: 81,
                url: "https://cdn.excluded.example/file.bin",
                finalUrl: "https://cdn.excluded.example/file.bin",
                bytesReceived: 50_000,
                state: "complete",
            }),
        );
        await tracker.whenDownloadsIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 15_000,
        });
    });
});
