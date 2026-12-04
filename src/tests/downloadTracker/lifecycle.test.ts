import { describe, expect, jest, test } from "bun:test";

import { fakeBrowser } from "@webext-core/fake-browser";

import { getAllSiteUsage, getAllWatchHistory, getDownloadCheckpoints } from "@/db";
import { DOWNLOAD_DEDUP_HOLD_MS } from "@/entrypoints/background/downloadDedup";
import {
    DOWNLOAD_POLL_INTERVAL_MS,
    resolveDownloadOrigin,
} from "@/entrypoints/background/downloadTracker";
import { trackRequest } from "@/entrypoints/background/usageTracker";

import {
    DEFAULT_TIME_ISO,
    makeDownloadItem,
    makeWebRequestDetails,
    origin,
    setupDownloadTrackerHarness,
} from "./helpers";

const { createTestHarness } = setupDownloadTrackerHarness();

describe("resolveDownloadOrigin", () => {
    test("prefers web referrer, then finalUrl, then url, and skips blob, data, and extension URLs", () => {
        expect(
            resolveDownloadOrigin({
                referrer: "https://app.example.com/releases/v1",
                finalUrl: "https://cdn.example.net/files/app.zip",
                url: "https://downloads.example.org/redirect",
            }),
        ).toBe(origin("https://app.example.com"));

        expect(
            resolveDownloadOrigin({
                referrer: "",
                finalUrl: "https://cdn.example.net/files/app.zip",
                url: "https://downloads.example.org/redirect",
            }),
        ).toBe(origin("https://cdn.example.net"));

        expect(
            resolveDownloadOrigin({
                referrer: "",
                finalUrl: "",
                url: "https://downloads.example.org/app.zip",
            }),
        ).toBe(origin("https://downloads.example.org"));

        expect(
            resolveDownloadOrigin({
                referrer: "https://example.com/export",
                finalUrl: "blob:https://example.com/1234",
                url: "blob:https://example.com/1234",
            }),
        ).toBeUndefined();

        expect(
            resolveDownloadOrigin({
                referrer: "https://example.com/export",
                finalUrl: "data:text/plain;base64,SGVsbG8=",
                url: "data:text/plain;base64,SGVsbG8=",
            }),
        ).toBeUndefined();

        expect(
            resolveDownloadOrigin({
                referrer: "chrome-extension://abcdef/dashboard.html",
                finalUrl: "https://cdn.example.com/file.zip",
                url: "https://cdn.example.com/file.zip",
            }),
        ).toBeUndefined();

        expect(
            resolveDownloadOrigin({
                referrer: "",
                finalUrl: "moz-extension://1234/export.json",
                url: "moz-extension://1234/export.json",
            }),
        ).toBeUndefined();
    });
});

describe("createDownloadTracker lifecycle", () => {
    test("records incremental deltas via polling, updates badge, skips watchHistory, and stops when complete", async () => {
        const { controller, tracker } = createTestHarness();
        await tracker.whenIdle();

        controller.emitCreated(
            makeDownloadItem({
                id: 1,
                referrer: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                url: "https://cdn.example.com/archive.zip",
                finalUrl: "https://cdn.example.com/archive.zip",
                bytesReceived: 10_000,
            }),
        );
        await tracker.whenIdle();

        expect(tracker.activeCount).toBe(1);
        expect(tracker.isPolling).toBe(true);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://www.youtube.com")]: 10_000,
        });
        expect(await getAllWatchHistory()).toEqual([]);

        controller.updateItem(1, { bytesReceived: 35_000 });
        await jest.advanceTimersByTimeAsync(DOWNLOAD_POLL_INTERVAL_MS);
        await tracker.whenIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://www.youtube.com")]: 35_000,
        });
        expect(await fakeBrowser.action.getBadgeText({})).toBe("35K");

        controller.updateItem(1, { bytesReceived: 50_000, state: "complete" });
        controller.emitChanged({
            id: 1,
            state: { previous: "in_progress", current: "complete" },
        });
        await tracker.whenIdle();

        expect(tracker.activeCount).toBe(0);
        expect(tracker.isPolling).toBe(false);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://www.youtube.com")]: 50_000,
        });
        expect(await getDownloadCheckpoints()).toEqual([]);
        expect(await getAllWatchHistory()).toEqual([]);
    });

    test("skips extension-initiated downloads without polling, recording usage, or touching dedup", async () => {
        const { controller, dedup, ingestion, tracker } = createTestHarness();
        await tracker.whenIdle();

        const tab = await fakeBrowser.tabs.create({ url: "https://example.com/page" });
        controller.emitCreated(
            makeDownloadItem({
                id: 2,
                referrer: "chrome-extension://abcdef/dashboard.html",
                url: "https://example.com/report.pdf",
                finalUrl: "https://example.com/report.pdf",
                bytesReceived: 12_000,
            }),
        );
        await tracker.whenIdle();

        expect(tracker.activeCount).toBe(0);
        expect(tracker.isPolling).toBe(false);
        expect(await getAllSiteUsage()).toEqual([]);

        await trackRequest(
            ingestion,
            makeWebRequestDetails({
                tabId: tab.id,
                url: "https://example.com/report.pdf",
                responseHeaders: [{ name: "Content-Length", value: "8000" }],
            }),
            dedup,
        );
        await jest.advanceTimersByTimeAsync(DOWNLOAD_DEDUP_HOLD_MS);
        await ingestion.flush();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://example.com")]: 8_000,
        });
    });

    test("retains partial bytes on non-resumable interrupt and removes checkpoint", async () => {
        const { controller, tracker } = createTestHarness();
        await tracker.whenIdle();

        controller.emitCreated(
            makeDownloadItem({
                id: 3,
                url: "https://files.example.com/video.iso",
                finalUrl: "https://files.example.com/video.iso",
                bytesReceived: 15_000,
            }),
        );
        await tracker.whenIdle();

        controller.updateItem(3, {
            bytesReceived: 22_000,
            state: "interrupted",
            canResume: false,
        });
        controller.emitChanged({
            id: 3,
            state: { previous: "in_progress", current: "interrupted" },
        });
        await tracker.whenIdle();

        expect(tracker.activeCount).toBe(0);
        expect(tracker.isPolling).toBe(false);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 22_000,
        });
        expect(await getDownloadCheckpoints()).toEqual([]);
    });

    test("keeps checkpoint without polling for resumable interrupt and counts only new bytes on resume", async () => {
        const { controller, tracker } = createTestHarness();
        await tracker.whenIdle();

        controller.emitCreated(
            makeDownloadItem({
                id: 4,
                url: "https://files.example.com/game.bin",
                finalUrl: "https://files.example.com/game.bin",
                bytesReceived: 40_000,
                canResume: true,
            }),
        );
        await tracker.whenIdle();

        controller.updateItem(4, {
            bytesReceived: 60_000,
            state: "interrupted",
            canResume: true,
        });
        controller.emitChanged({
            id: 4,
            state: { previous: "in_progress", current: "interrupted" },
        });
        await tracker.whenIdle();

        expect(tracker.isPolling).toBe(false);
        expect(await getDownloadCheckpoints()).toEqual([
            { id: 4, startTime: DEFAULT_TIME_ISO, bytesReceived: 60_000 },
        ]);

        controller.updateItem(4, { bytesReceived: 95_000, state: "in_progress" });
        controller.emitChanged({
            id: 4,
            state: { previous: "interrupted", current: "in_progress" },
        });
        await tracker.whenIdle();

        expect(tracker.isPolling).toBe(true);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 95_000,
        });

        controller.updateItem(4, { bytesReceived: 100_000, state: "complete" });
        controller.emitChanged({
            id: 4,
            state: { previous: "in_progress", current: "complete" },
        });
        await tracker.whenIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 100_000,
        });
        expect(await getDownloadCheckpoints()).toEqual([]);
    });

    test("counts restarted bytes from zero when bytesReceived drops on non-Range resume", async () => {
        const { controller, tracker } = createTestHarness();
        await tracker.whenIdle();

        controller.emitCreated(
            makeDownloadItem({
                id: 5,
                url: "https://files.example.com/no-range.bin",
                finalUrl: "https://files.example.com/no-range.bin",
                bytesReceived: 50_000,
                canResume: true,
            }),
        );
        await tracker.whenIdle();

        controller.updateItem(5, { state: "interrupted", canResume: true });
        controller.emitChanged({
            id: 5,
            state: { previous: "in_progress", current: "interrupted" },
        });
        await tracker.whenIdle();

        controller.updateItem(5, { bytesReceived: 12_000, state: "in_progress" });
        controller.emitChanged({
            id: 5,
            state: { previous: "interrupted", current: "in_progress" },
        });
        await tracker.whenIdle();

        controller.updateItem(5, { bytesReceived: 50_000, state: "complete" });
        controller.emitChanged({
            id: 5,
            state: { previous: "in_progress", current: "complete" },
        });
        await tracker.whenIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 100_000,
        });
    });

    test("stops polling while paused, resumes on unpause, and cleans up on erased", async () => {
        const { controller, tracker } = createTestHarness();
        await tracker.whenIdle();

        controller.emitCreated(
            makeDownloadItem({
                id: 6,
                url: "https://files.example.com/paused.zip",
                finalUrl: "https://files.example.com/paused.zip",
                bytesReceived: 10_000,
            }),
        );
        await tracker.whenIdle();
        expect(tracker.isPolling).toBe(true);

        controller.updateItem(6, { paused: true, bytesReceived: 14_000 });
        controller.emitChanged({ id: 6, paused: { previous: false, current: true } });
        await tracker.whenIdle();

        expect(tracker.activeCount).toBe(0);
        expect(tracker.isPolling).toBe(false);
        expect(await getDownloadCheckpoints()).toEqual([
            { id: 6, startTime: DEFAULT_TIME_ISO, bytesReceived: 14_000 },
        ]);

        controller.updateItem(6, { paused: false, bytesReceived: 20_000 });
        controller.emitChanged({ id: 6, paused: { previous: true, current: false } });
        await tracker.whenIdle();

        expect(tracker.isPolling).toBe(true);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 20_000,
        });

        controller.emitErased(6);
        await tracker.whenIdle();

        expect(tracker.isPolling).toBe(false);
        expect(await getDownloadCheckpoints()).toEqual([]);
    });
});
