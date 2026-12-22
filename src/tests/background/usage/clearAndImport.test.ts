import { describe, expect, test } from "bun:test";

import { getSiteKey } from "@shared/domain/domain";
import { toVideoKey } from "@shared/domain/platformUrl";
import { getDateKey } from "@shared/utils/dateUtils";
import { fakeBrowser } from "@webext-core/fake-browser";

import { refreshUsageBadge } from "@/badge";
import { commitDownloadProgress, getAllSiteUsage, getAllWatchHistory } from "@/db";
import type { UsageTracker } from "@/entrypoints/background/usage";

import { waitFor } from "../../waitFor";
import {
    makeDownloadItem,
    origin,
    setupUsageHarness,
    startDownloadTracker,
    triggerCompletedRequest,
} from "./helpers";

const { cleanups } = setupUsageHarness();

const VIDEO_KEY = toVideoKey("youtube", "dQw4w9WgXcQ");
const YOUTUBE = origin("https://www.youtube.com");
const GITHUB = origin("https://github.com");
const DOWNLOAD_HOST = origin("https://cdn.example.com");

async function bufferVideoRequest(tracker: UsageTracker, contentLength: string) {
    const tab = await fakeBrowser.tabs.create({
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    });
    triggerCompletedRequest(contentLength, { tabId: tab.id });
    await waitFor(() => {
        expect(tracker.hasPendingUsage).toBe(true);
    });
}

/** Leaves 5 KB buffered, and a download with 1 MB saved and 8 MB received but not yet counted. */
async function startWithUnsavedUsage() {
    const { controller, tracker } = startDownloadTracker(cleanups);
    await tracker.whenDownloadsIdle();
    controller.emitCreated(makeDownloadItem({ id: 1, bytesReceived: 1_000_000 }));
    await tracker.whenDownloadsIdle();
    controller.updateItem(1, { bytesReceived: 9_000_000 });
    await bufferVideoRequest(tracker, "5000");

    const settle = async () => {
        await tracker.whenDownloadsIdle();
        await tracker.flush();
    };
    return { controller, tracker, settle };
}

async function expectNothingStored() {
    expect(await getAllSiteUsage()).toEqual([]);
    expect(await getAllWatchHistory()).toEqual([]);
}

describe("clearUsage", () => {
    test("unsaved bytes do not come back, and later bytes are counted", async () => {
        const { controller, tracker, settle } = await startWithUnsavedUsage();

        await tracker.clearUsage();
        await settle();
        await expectNothingStored();

        await bufferVideoRequest(tracker, "7000");
        controller.updateItem(1, { bytesReceived: 9_250_000, state: "complete" });
        controller.emitChanged({ id: 1, state: { current: "complete" } });
        await settle();
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [YOUTUBE]: 7_000,
            [DOWNLOAD_HOST]: 250_000,
        });
    });

    test("waits for a running flush, and its bytes do not come back when it fails", async () => {
        const commitGate = Promise.withResolvers<boolean>();
        const { tracker } = startDownloadTracker(cleanups, {
            deps: { commitUsageBatch: () => commitGate.promise },
        });
        await bufferVideoRequest(tracker, "5000");

        const flushed = tracker.flush();
        const cleared = tracker.clearUsage();
        await new Promise((resolve) => setTimeout(resolve, 20));
        commitGate.reject(new Error("commit failed"));
        await expect(flushed).rejects.toThrow("commit failed");
        await cleared;

        expect(tracker.hasPendingUsage).toBe(false);
    });

    test("waits for a running download commit", async () => {
        const commitStarted = Promise.withResolvers<void>();
        const commitGate = Promise.withResolvers<void>();
        const { controller, tracker } = startDownloadTracker(cleanups, {
            deps: {
                commitDownloadProgress: async (batch) => {
                    commitStarted.resolve();
                    await commitGate.promise;
                    await commitDownloadProgress(batch);
                },
            },
        });
        await tracker.whenDownloadsIdle();
        controller.emitCreated(makeDownloadItem({ id: 1, bytesReceived: 1_000_000 }));
        await commitStarted.promise;

        const cleared = tracker.clearUsage();
        await new Promise((resolve) => setTimeout(resolve, 20));
        commitGate.resolve();
        await cleared;
        await tracker.whenDownloadsIdle();

        await expectNothingStored();
    });
});

describe("deleteUsage", () => {
    test("a site's unsaved bytes do not come back, and other sites keep theirs", async () => {
        const { controller, tracker, settle } = await startWithUnsavedUsage();

        await tracker.deleteUsage({ type: "site", siteKey: getSiteKey(DOWNLOAD_HOST) });
        await settle();
        expect((await getAllSiteUsage())[0]?.usage).toEqual({ [YOUTUBE]: 5_000 });

        controller.updateItem(1, { bytesReceived: 9_250_000, state: "complete" });
        controller.emitChanged({ id: 1, state: { current: "complete" } });
        await settle();
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [YOUTUBE]: 5_000,
            [DOWNLOAD_HOST]: 250_000,
        });
    });

    test("today's unsaved bytes do not come back", async () => {
        const { tracker, settle } = await startWithUnsavedUsage();
        await refreshUsageBadge();
        expect(await fakeBrowser.action.getBadgeText({})).toBe("1M");

        await tracker.deleteUsage({ type: "day", day: getDateKey() });
        await settle();

        await expectNothingStored();
        expect(await fakeBrowser.action.getBadgeText({})).toBe("");
    });

    test("a video's unsaved bytes do not come back, and site usage stays", async () => {
        const { tracker, settle } = await startWithUnsavedUsage();

        await tracker.deleteUsage({ type: "video", day: getDateKey(), videoKey: VIDEO_KEY });
        await settle();

        expect(await getAllWatchHistory()).toEqual([]);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [YOUTUBE]: 5_000,
            [DOWNLOAD_HOST]: 9_000_000,
        });
    });
});

describe("importUsage", () => {
    test("drops unsaved site bytes and keeps buffered watch history", async () => {
        const { tracker, settle } = await startWithUnsavedUsage();
        const imported = [{ day: getDateKey(), usage: { [GITHUB]: 3_000 } }];

        await tracker.importUsage(JSON.stringify(imported));
        await settle();

        expect(await getAllSiteUsage()).toEqual(imported);
        expect((await getAllWatchHistory())[0]?.videos).toEqual({ [VIDEO_KEY]: 5_000 });
    });

    test("keeps unsaved bytes when the database write fails", async () => {
        const { tracker, settle } = await startWithUnsavedUsage();
        const day = { day: "2026-05-01", usage: { [GITHUB]: 1 } };

        await expect(tracker.importUsage(JSON.stringify([day, day]))).rejects.toThrow();
        await settle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [YOUTUBE]: 5_000,
            [DOWNLOAD_HOST]: 9_000_000,
        });
    });
});
