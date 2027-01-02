import { describe, expect, spyOn, test } from "bun:test";

import type { Origin, UsageDeletion, VideoKey } from "@app-types/types";
import { getSiteKey } from "@shared/domain/domain";
import { toVideoKey } from "@shared/domain/platformUrl";
import { getDateKey, shiftDateKey } from "@shared/utils/dateUtils";
import { fakeBrowser } from "@webext-core/fake-browser";

import {
    commitDownloadProgress,
    commitUsageBatch,
    getAllSiteUsage,
    getAllWatchHistory,
    getVideoMetadataByVideoKey,
} from "@/db";
import type { UsageTracker } from "@/entrypoints/background/usage";

import { stubFetch } from "../../fetchStub";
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

async function bufferVideoRequest(
    tracker: UsageTracker,
    contentLength: string,
    url = "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
) {
    const tab = await fakeBrowser.tabs.create({ url });
    triggerCompletedRequest(contentLength, { tabId: tab.id });
    await waitFor(() => {
        expect(tracker.hasPendingUsage).toBe(true);
    });
}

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
    test.each<{
        deletion: UsageDeletion;
        usage: Record<Origin, number>;
        videos?: Record<VideoKey, number>;
    }>([
        {
            deletion: { type: "site", siteKey: getSiteKey(DOWNLOAD_HOST) },
            usage: { [YOUTUBE]: 5_000, [DOWNLOAD_HOST]: 250_000 },
            videos: { [VIDEO_KEY]: 5_000 },
        },
        {
            deletion: { type: "dates", from: getDateKey(), to: getDateKey() },
            usage: { [DOWNLOAD_HOST]: 250_000 },
        },
        {
            deletion: { type: "video", day: getDateKey(), videoKey: VIDEO_KEY },
            usage: { [YOUTUBE]: 5_000, [DOWNLOAD_HOST]: 9_250_000 },
        },
    ])("deleting a $deletion.type drops its unsaved bytes and counts later ones", async (row) => {
        const { controller, tracker, settle } = await startWithUnsavedUsage();

        await tracker.deleteUsage(row.deletion);
        controller.updateItem(1, { bytesReceived: 9_250_000, state: "complete" });
        controller.emitChanged({ id: 1, state: { current: "complete" } });
        await settle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual(row.usage);
        expect((await getAllWatchHistory())[0]?.videos).toEqual(row.videos);
    });
});

test("a deletion fails when unsaved download bytes cannot be saved first", async () => {
    const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
    cleanups.push(() => consoleErrorSpy.mockRestore());
    const { controller, tracker } = await startWithUnsavedUsage();
    const search = controller.api.search;
    controller.api.search = () => Promise.reject(new Error("downloads unavailable"));

    await expect(
        tracker.deleteUsage({ type: "site", siteKey: getSiteKey(DOWNLOAD_HOST) }),
    ).rejects.toThrow();

    await tracker.deleteUsage({ type: "video", day: getDateKey(), videoKey: VIDEO_KEY });
    expect(await getAllWatchHistory()).toEqual([]);

    controller.api.search = search;
    expect((await getAllSiteUsage())[0]?.usage[DOWNLOAD_HOST]).toBe(1_000_000);
});

test("a failed badge update does not make a clear look failed", async () => {
    const { tracker } = await startWithUnsavedUsage();
    const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
    const badgeSpy = spyOn(fakeBrowser.action, "setBadgeText").mockImplementation(() =>
        Promise.reject(new Error("badge unavailable")),
    );
    cleanups.push(
        () => consoleErrorSpy.mockRestore(),
        () => badgeSpy.mockRestore(),
    );

    await tracker.clearUsage();

    expect(await getAllSiteUsage()).toEqual([]);
});

describe("video titles after usage is removed", () => {
    const KICK_LIVE_URL = "https://kick.com/xqc";
    const KICK_VIDEO_KEY = toVideoKey("kick", "xqc");
    const YESTERDAY = shiftDateKey(getDateKey(), -1);

    async function watchKick(respond: () => Response | Promise<Response>) {
        const fetchStub = stubFetch(respond);
        const { tracker } = startDownloadTracker(cleanups, { deps: { recordMetadata: undefined } });
        await tracker.whenDownloadsIdle();
        await bufferVideoRequest(tracker, "5000", KICK_LIVE_URL);
        await waitFor(() => {
            expect(fetchStub).toHaveBeenCalled();
        });
        return tracker;
    }

    async function expectTitleStored() {
        await waitFor(async () => {
            expect(await getVideoMetadataByVideoKey(KICK_VIDEO_KEY)).toBeDefined();
        });
    }

    test.each<[string, (tracker: UsageTracker) => Promise<null>]>([
        ["clearing", (tracker) => tracker.clearUsage()],
        [
            "deleting the day",
            (tracker) =>
                tracker.deleteUsage({ type: "dates", from: getDateKey(), to: getDateKey() }),
        ],
        [
            "deleting the video",
            (tracker) =>
                tracker.deleteUsage({
                    type: "video",
                    day: getDateKey(),
                    videoKey: KICK_VIDEO_KEY,
                }),
        ],
    ])("%s fetches the title again if the video keeps playing", async (_, remove) => {
        const tracker = await watchKick(() => new Response("<html></html>"));
        await expectTitleStored();

        await remove(tracker);
        expect(await getVideoMetadataByVideoKey(KICK_VIDEO_KEY)).toBeUndefined();

        await bufferVideoRequest(tracker, "5000", KICK_LIVE_URL);
        await expectTitleStored();
    });

    test("a title that arrives after clearing is not saved", async () => {
        const page = Promise.withResolvers<Response>();
        const tracker = await watchKick(() => page.promise);

        await tracker.clearUsage();
        page.resolve(new Response("<html></html>"));
        await new Promise((resolve) => setTimeout(resolve, 20));

        expect(await getVideoMetadataByVideoKey(KICK_VIDEO_KEY)).toBeUndefined();
    });

    test("a title that arrives after an import is saved, because imports keep watched videos", async () => {
        const page = Promise.withResolvers<Response>();
        const tracker = await watchKick(() => page.promise);

        await tracker.importUsage("[]");
        page.resolve(new Response("<html></html>"));

        await expectTitleStored();
    });

    test.each<{ deletion: UsageDeletion }>([
        { deletion: { type: "site", siteKey: getSiteKey(GITHUB) } },
        { deletion: { type: "dates", from: YESTERDAY, to: YESTERDAY } },
    ])("deleting other $deletion.type keeps a title that arrives meanwhile", async (row) => {
        const page = Promise.withResolvers<Response>();
        const fetchStub = stubFetch(() => page.promise);
        const { controller, tracker } = startDownloadTracker(cleanups, {
            deps: { recordMetadata: undefined },
        });
        await tracker.whenDownloadsIdle();
        await bufferVideoRequest(tracker, "5000", KICK_LIVE_URL);
        await waitFor(() => {
            expect(fetchStub).toHaveBeenCalled();
        });
        const downloads = Promise.withResolvers<chrome.downloads.DownloadItem[]>();
        controller.api.search = () => downloads.promise;

        const deleted = tracker.deleteUsage(row.deletion);
        page.resolve(new Response("<html></html>"));
        await new Promise((resolve) => setTimeout(resolve, 20));
        downloads.resolve([]);
        await deleted;

        await expectTitleStored();
    });

    test("a title requested while a deletion is still waiting is not saved", async () => {
        const page = Promise.withResolvers<Response>();
        const fetchStub = stubFetch(() => page.promise);
        const { controller, tracker } = startDownloadTracker(cleanups, {
            deps: { recordMetadata: undefined },
        });
        await tracker.whenDownloadsIdle();
        const downloads = Promise.withResolvers<chrome.downloads.DownloadItem[]>();
        controller.api.search = () => downloads.promise;

        const deletion = tracker.deleteUsage({
            type: "dates",
            from: getDateKey(),
            to: getDateKey(),
        });
        await bufferVideoRequest(tracker, "5000", KICK_LIVE_URL);
        await waitFor(() => {
            expect(fetchStub).toHaveBeenCalled();
        });
        downloads.resolve([]);
        await deletion;
        page.resolve(new Response("<html></html>"));
        await new Promise((resolve) => setTimeout(resolve, 20));

        expect(await getVideoMetadataByVideoKey(KICK_VIDEO_KEY)).toBeUndefined();
    });
});

describe("importUsage", () => {
    test("drops unsaved site bytes and keeps buffered watch history", async () => {
        const { tracker, settle } = await startWithUnsavedUsage();
        const imported = [
            { day: getDateKey(), usage: { [GITHUB]: 3_000 }, uploads: { [GITHUB]: 1_000 } },
        ];

        await tracker.importUsage(JSON.stringify(imported));
        await settle();

        expect(await getAllSiteUsage()).toEqual(imported);
        expect((await getAllWatchHistory())[0]?.videos).toEqual({ [VIDEO_KEY]: 5_000 });
    });

    test("drops unsaved uploads together with their total", async () => {
        let shouldFail = true;
        const { tracker } = startDownloadTracker(cleanups, {
            deps: {
                commitUsageBatch: async (batch) => {
                    if (shouldFail) throw new Error("commit failed");
                    return await commitUsageBatch(batch);
                },
            },
        });
        const sender = { url: GITHUB };
        await expect(
            tracker.recordSenderUsage(sender, { downloaded: 0, uploaded: 9_000 }),
        ).rejects.toThrow("commit failed");
        shouldFail = false;

        await tracker.importUsage("[]");
        await tracker.recordSenderUsage(sender, { downloaded: 50, uploaded: 0 });

        expect(await getAllSiteUsage()).toEqual([{ day: getDateKey(), usage: { [GITHUB]: 50 } }]);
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
