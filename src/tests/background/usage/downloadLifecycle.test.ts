import { describe, expect, test } from "bun:test";

import { fakeBrowser } from "@webext-core/fake-browser";

import { getAllSiteUsage, getAllWatchHistory } from "@/db";

import {
    flushMicrotasks,
    makeDownloadItem,
    origin,
    setupUsageHarness,
    startDownloadTracker,
    triggerCompletedRequest,
} from "./helpers";

const { cleanups } = setupUsageHarness({ fakeTimers: true });

describe("download origin resolution and lifecycle", () => {
    test("prefers web referrer, then finalUrl, then url, and skips blob, data, and extension URLs", async () => {
        const { controller, tracker } = startDownloadTracker(cleanups);
        await tracker.whenDownloadsIdle();

        controller.emitCreated(
            makeDownloadItem({
                id: 1,
                referrer: "https://github.com/org/repo/releases",
                url: "https://github.com/org/repo/releases/download/v1/app.zip",
                finalUrl: "https://objects.githubusercontent.com/file.zip",
                bytesReceived: 10_000,
                state: "complete",
            }),
        );
        controller.emitCreated(
            makeDownloadItem({
                id: 2,
                referrer: "",
                url: "https://short.example.com/dl",
                finalUrl: "https://cdn.example.com/archive.tar.gz",
                bytesReceived: 20_000,
                state: "complete",
            }),
        );
        controller.emitCreated(
            makeDownloadItem({
                id: 3,
                referrer: "",
                url: "https://downloads.example.org/file.iso",
                finalUrl: "",
                bytesReceived: 30_000,
                state: "complete",
            }),
        );
        controller.emitCreated(
            makeDownloadItem({
                id: 4,
                referrer: "https://example.com/export",
                url: "blob:https://example.com/550e8400-e29b-41d4-a716-446655440000",
                finalUrl: "blob:https://example.com/550e8400-e29b-41d4-a716-446655440000",
                bytesReceived: 40_000,
                state: "complete",
            }),
        );
        controller.emitCreated(
            makeDownloadItem({
                id: 5,
                referrer: "https://example.com/export",
                url: "data:text/plain;base64,aGVsbG8=",
                finalUrl: "data:text/plain;base64,aGVsbG8=",
                bytesReceived: 50_000,
                state: "complete",
            }),
        );
        controller.emitCreated(
            makeDownloadItem({
                id: 6,
                referrer: "chrome-extension://abcdef/dashboard.html",
                url: "https://cdn.example.com/ext-initiated.bin",
                finalUrl: "https://cdn.example.com/ext-initiated.bin",
                bytesReceived: 60_000,
                state: "complete",
            }),
        );
        controller.emitCreated(
            makeDownloadItem({
                id: 7,
                referrer: "moz-extension://1234/dashboard.html",
                url: "https://cdn.example.com/ff-ext.bin",
                finalUrl: "https://cdn.example.com/ff-ext.bin",
                bytesReceived: 70_000,
                state: "complete",
            }),
        );
        await tracker.whenDownloadsIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://github.com")]: 10_000,
            [origin("https://cdn.example.com")]: 20_000,
            [origin("https://downloads.example.org")]: 30_000,
        });
        expect(await getAllWatchHistory()).toEqual([]);

        const tab = await fakeBrowser.tabs.create({ url: "https://example.com/page" });
        triggerCompletedRequest("60000", {
            tabId: tab.id,
            type: "main_frame",
            url: "https://cdn.example.com/ext-initiated.bin",
        });
        await flushMicrotasks();
        await tracker.flush();
        expect((await getAllSiteUsage())[0]?.usage[origin("https://cdn.example.com")]).toBe(80_000);
    });

    test("records completed and interrupted downloads, updates badge, skips watchHistory, and cleans up on erased", async () => {
        const { controller, tracker } = startDownloadTracker(cleanups);
        await tracker.whenDownloadsIdle();

        controller.emitCreated(
            makeDownloadItem({
                id: 10,
                referrer: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                url: "https://cdn.example.com/video.mp4",
                finalUrl: "https://cdn.example.com/video.mp4",
                bytesReceived: 0,
            }),
        );
        await tracker.whenDownloadsIdle();
        expect(await getAllSiteUsage()).toEqual([]);

        controller.updateItem(10, { bytesReceived: 100_000, state: "complete" });
        controller.emitChanged({
            id: 10,
            state: { previous: "in_progress", current: "complete" },
        });
        await tracker.whenDownloadsIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://www.youtube.com")]: 100_000,
        });
        expect(await getAllWatchHistory()).toEqual([]);
        expect(await fakeBrowser.action.getBadgeText({})).toBe("100K");

        controller.emitCreated(
            makeDownloadItem({
                id: 11,
                url: "https://files.example.com/partial.bin",
                finalUrl: "https://files.example.com/partial.bin",
                bytesReceived: 0,
            }),
        );
        controller.updateItem(11, {
            bytesReceived: 45_000,
            state: "interrupted",
            canResume: false,
        });
        controller.emitChanged({
            id: 11,
            state: { previous: "in_progress", current: "interrupted" },
        });
        await tracker.whenDownloadsIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://www.youtube.com")]: 100_000,
            [origin("https://files.example.com")]: 45_000,
        });

        controller.emitCreated(
            makeDownloadItem({
                id: 12,
                url: "https://files.example.com/erased.bin",
                finalUrl: "https://files.example.com/erased.bin",
                bytesReceived: 0,
            }),
        );
        controller.emitErased(12);
        await tracker.whenDownloadsIdle();

        const tab = await fakeBrowser.tabs.create({ url: "https://files.example.com/page" });
        triggerCompletedRequest("5000", {
            tabId: tab.id,
            type: "main_frame",
            url: "https://files.example.com/erased.bin",
        });
        await flushMicrotasks();
        await tracker.flush();
        expect((await getAllSiteUsage())[0]?.usage[origin("https://files.example.com")]).toBe(
            50_000,
        );
    });
});
