import { describe, expect, setSystemTime, spyOn, test } from "bun:test";

import { toVideoKey } from "@shared/domain/platformUrl";
import { exportSiteUsageJson } from "@shared/domain/usage";
import { getDateKey, toDateKey } from "@shared/utils/dateUtils";
import { fakeBrowser } from "@webext-core/fake-browser";

import { refreshUsageBadge } from "@/badge";
import {
    addSiteUsage,
    addVideoMetadata,
    addWatchHistory,
    commitDownloadProgress,
    commitUsageBatch,
    getAllSiteUsage,
    getAllWatchHistory,
    getVideoMetadataByVideoKey,
    setAllSiteUsage,
    type SiteUsage,
} from "@/db";
import { createUsageTracker, type UsageTrackerDeps } from "@/entrypoints/background/usage";

import { waitFor } from "../../waitFor";
import {
    DEFAULT_TIME_ISO,
    FakeDownloadsController,
    FakePermissionsController,
    makeDownloadItem,
    origin,
    setupUsageHarness,
    startDownloadTracker,
    triggerCompletedRequest,
} from "./helpers";

const { cleanups } = setupUsageHarness();

const VIDEO_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const VIDEO_KEY = toVideoKey("youtube", "dQw4w9WgXcQ");
const YOUTUBE = origin("https://www.youtube.com");
const GITHUB = origin("https://github.com");
const DOWNLOAD_HOST = origin("https://cdn.example.com");

function dateKey(value: string) {
    const parsed = toDateKey(value);
    if (!parsed) throw new Error(`Invalid test date key: ${value}`);
    return parsed;
}

function startTracker(deps: Pick<UsageTrackerDeps, "commitUsageBatch"> = {}) {
    const tracker = createUsageTracker({
        downloads: null,
        recordMetadata: async () => {},
        ...deps,
    });
    cleanups.push(tracker.start());
    return tracker;
}

async function bufferVideoRequest(
    tracker: ReturnType<typeof createUsageTracker>,
    contentLength: string,
) {
    const tab = await fakeBrowser.tabs.create({ url: VIDEO_URL });
    triggerCompletedRequest(contentLength, { tabId: tab.id });
    await waitFor(() => {
        expect(tracker.hasPendingUsage).toBe(true);
    });
}

describe("clearUsage", () => {
    test("wipes stored usage and resets the badge", async () => {
        await addSiteUsage({ [YOUTUBE]: 1_200_000, [GITHUB]: 300_000 });
        await addWatchHistory({ [VIDEO_KEY]: 1_200_000 });
        await addVideoMetadata({
            type: "youtube",
            mediaId: "dQw4w9WgXcQ",
            title: "Never Gonna Give You Up",
            channelName: "Rick Astley",
            channelUrl: "https://www.youtube.com/@RickAstleyYT",
            thumbnailUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
        });
        await refreshUsageBadge();
        expect(await fakeBrowser.action.getBadgeText({})).toBe("2M");

        await startTracker().clearUsage();

        expect(await getAllSiteUsage()).toEqual([]);
        expect(await getAllWatchHistory()).toEqual([]);
        expect(await getVideoMetadataByVideoKey(VIDEO_KEY)).toBeUndefined();
        expect(await fakeBrowser.action.getBadgeText({})).toBe("");
    });

    test("bytes buffered before a clear do not come back, and bytes after it are counted", async () => {
        const tracker = startTracker();
        await bufferVideoRequest(tracker, "5000000");

        await tracker.clearUsage();
        await tracker.flush();

        expect(await getAllSiteUsage()).toEqual([]);
        expect(await getAllWatchHistory()).toEqual([]);
        expect(await fakeBrowser.action.getBadgeText({})).toBe("");

        await bufferVideoRequest(tracker, "7000");
        await tracker.flush();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({ [YOUTUBE]: 7_000 });
        expect((await getAllWatchHistory())[0]?.videos).toEqual({ [VIDEO_KEY]: 7_000 });
    });

    test("a flush that fails while a clear is running does not restore old bytes", async () => {
        const commitGate = Promise.withResolvers<void>();
        let failNextCommit = true;
        const tracker = startTracker({
            commitUsageBatch: async (batch) => {
                if (failNextCommit) {
                    failNextCommit = false;
                    await commitGate.promise;
                    throw new Error("commit failed");
                }
                return await commitUsageBatch(batch);
            },
        });
        await bufferVideoRequest(tracker, "5000000");

        const failedFlush = tracker.flush();
        const cleared = tracker.clearUsage();
        commitGate.resolve();
        await expect(failedFlush).rejects.toThrow("commit failed");
        await cleared;
        await tracker.flush();

        expect(await getAllSiteUsage()).toEqual([]);
        expect(await getAllWatchHistory()).toEqual([]);
    });

    test("a flush that commits late does not write old bytes after a clear", async () => {
        const commitGate = Promise.withResolvers<void>();
        const tracker = startTracker({
            commitUsageBatch: async (batch) => {
                await commitGate.promise;
                return await commitUsageBatch(batch);
            },
        });
        await bufferVideoRequest(tracker, "5000000");

        const lateFlush = tracker.flush();
        const cleared = tracker.clearUsage();
        await new Promise((resolve) => setTimeout(resolve, 20));
        commitGate.resolve();
        await Promise.all([lateFlush, cleared]);

        expect(await getAllSiteUsage()).toEqual([]);
        expect(await getAllWatchHistory()).toEqual([]);
    });

    test("a download keeps counting after a clear without charging bytes received before it", async () => {
        const { controller, tracker } = startDownloadTracker(cleanups);
        await tracker.whenDownloadsIdle();
        controller.emitCreated(makeDownloadItem({ id: 1, bytesReceived: 1_000_000 }));
        await tracker.whenDownloadsIdle();
        controller.updateItem(1, { bytesReceived: 9_000_000 });

        await tracker.clearUsage();
        await tracker.whenDownloadsIdle();

        expect(await getAllSiteUsage()).toEqual([]);

        controller.updateItem(1, { bytesReceived: 9_250_000, state: "complete" });
        controller.emitChanged({ id: 1, state: { current: "complete" } });
        await tracker.whenDownloadsIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({ [DOWNLOAD_HOST]: 250_000 });
    });

    test("download bytes stay cleared when resetting the checkpoint fails", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());
        let failCommits = false;
        const { controller, tracker } = startDownloadTracker(cleanups, {
            deps: {
                commitDownloadProgress: async (batch) => {
                    if (failCommits) throw new Error("commit failed");
                    await commitDownloadProgress(batch);
                },
            },
        });
        await tracker.whenDownloadsIdle();
        controller.emitCreated(makeDownloadItem({ id: 1, bytesReceived: 1_000_000 }));
        await tracker.whenDownloadsIdle();
        controller.updateItem(1, { bytesReceived: 9_000_000 });

        failCommits = true;
        await tracker.clearUsage();
        await tracker.whenDownloadsIdle();
        failCommits = false;
        controller.emitChanged({ id: 1, paused: { current: false } });
        await tracker.whenDownloadsIdle();
        expect(await getAllSiteUsage()).toEqual([]);

        controller.updateItem(1, { bytesReceived: 9_250_000, state: "complete" });
        controller.emitChanged({ id: 1, state: { current: "complete" } });
        await tracker.whenDownloadsIdle();
        expect((await getAllSiteUsage())[0]?.usage).toEqual({ [DOWNLOAD_HOST]: 250_000 });
    });

    test("a download commit already running when a clear starts does not survive it", async () => {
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

        expect(await getAllSiteUsage()).toEqual([]);
    });

    test("a clear sent while the service worker starts does not charge an active download's backlog", async () => {
        await commitDownloadProgress({
            usage: { [DOWNLOAD_HOST]: 1_000_000 },
            upserts: [{ id: 1, startTime: DEFAULT_TIME_ISO, bytesReceived: 1_000_000 }],
            deletes: [],
        });
        const controller = new FakeDownloadsController();
        controller.items.set(1, makeDownloadItem({ id: 1, bytesReceived: 9_000_000 }));
        const searchGate = Promise.withResolvers<void>();
        controller.searchGate = searchGate.promise;
        const flushStarted = Promise.withResolvers<void>();
        const flushGate = Promise.withResolvers<void>();
        const tracker = createUsageTracker({
            downloads: controller.api,
            permissions: new FakePermissionsController(true).api,
            recordMetadata: async () => {},
            commitUsageBatch: async (batch) => {
                flushStarted.resolve();
                await flushGate.promise;
                return await commitUsageBatch(batch);
            },
        });
        const recorded = tracker.recordSenderUsage({ url: VIDEO_URL }, 5_000);
        await flushStarted.promise;

        cleanups.push(tracker.start());
        const cleared = tracker.clearUsage();
        await new Promise((resolve) => setTimeout(resolve, 20));
        flushGate.resolve();
        await new Promise((resolve) => setTimeout(resolve, 20));
        searchGate.resolve();
        await Promise.all([recorded, cleared]);
        await tracker.whenDownloadsIdle();

        expect(await getAllSiteUsage()).toEqual([]);

        controller.updateItem(1, { bytesReceived: 9_250_000, state: "complete" });
        controller.emitChanged({ id: 1, state: { current: "complete" } });
        await tracker.whenDownloadsIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({ [DOWNLOAD_HOST]: 250_000 });
    });
});

describe("importUsage", () => {
    test("replaces stored usage with an export and refreshes the badge", async () => {
        setSystemTime(new Date("2026-05-20T12:00:00"));
        const seeded: SiteUsage[] = [
            { day: dateKey("2026-05-19"), usage: { [YOUTUBE]: 12_000, [GITHUB]: 4_500 } },
            {
                day: dateKey("2026-05-20"),
                usage: { [YOUTUBE]: 2_500_000, [origin("data:text/plain,opaque")]: 512 },
            },
        ];
        await setAllSiteUsage(seeded);
        const exported = await exportSiteUsageJson();
        await setAllSiteUsage([{ day: dateKey("2026-05-18"), usage: { [GITHUB]: 1 } }]);

        await startTracker().importUsage(exported!);

        expect(await getAllSiteUsage()).toEqual(seeded);
        expect(await fakeBrowser.action.getBadgeText({})).toBe("3M");
    });

    test("rejects malformed JSON and schema violations without touching stored or buffered usage", async () => {
        const initial: SiteUsage[] = [{ day: dateKey("2026-05-01"), usage: { [GITHUB]: 1_000 } }];
        await setAllSiteUsage(initial);
        const tracker = startTracker();
        await bufferVideoRequest(tracker, "5000");

        await expect(tracker.importUsage("not json")).rejects.toThrow(SyntaxError);
        await expect(tracker.importUsage(JSON.stringify({ bad: true }))).rejects.toThrow();
        await expect(
            tracker.importUsage(
                JSON.stringify([{ day: "2026-02-30", usage: { [YOUTUBE]: 1_000 } }]),
            ),
        ).rejects.toThrow();
        expect(await getAllSiteUsage()).toEqual(initial);

        await tracker.flush();
        expect(await getAllSiteUsage()).toContainEqual({
            day: getDateKey(),
            usage: { [YOUTUBE]: 5_000 },
        });
    });

    test("drops buffered site bytes and keeps buffered watch history", async () => {
        const tracker = startTracker();
        await bufferVideoRequest(tracker, "5000000");
        const imported: SiteUsage[] = [{ day: getDateKey(), usage: { [GITHUB]: 3_000 } }];

        await tracker.importUsage(JSON.stringify(imported));
        await tracker.flush();

        expect(await getAllSiteUsage()).toEqual(imported);
        expect((await getAllWatchHistory())[0]?.videos).toEqual({ [VIDEO_KEY]: 5_000_000 });
    });

    test("does not add download bytes received before the import", async () => {
        const { controller, tracker } = startDownloadTracker(cleanups);
        await tracker.whenDownloadsIdle();
        controller.emitCreated(makeDownloadItem({ id: 1, bytesReceived: 1_000_000 }));
        await tracker.whenDownloadsIdle();
        controller.updateItem(1, { bytesReceived: 9_000_000 });
        const imported: SiteUsage[] = [{ day: getDateKey(), usage: { [GITHUB]: 3_000 } }];

        await tracker.importUsage(JSON.stringify(imported));
        controller.emitChanged({ id: 1, paused: { current: false } });
        await tracker.whenDownloadsIdle();

        expect(await getAllSiteUsage()).toEqual(imported);
    });

    test("keeps charging an active download when the import fails", async () => {
        const { controller, tracker } = startDownloadTracker(cleanups);
        await tracker.whenDownloadsIdle();
        controller.emitCreated(makeDownloadItem({ id: 1, bytesReceived: 1_000_000 }));
        await tracker.whenDownloadsIdle();
        controller.updateItem(1, { bytesReceived: 9_000_000 });
        const duplicateDays = [
            { day: "2026-05-01", usage: { [GITHUB]: 1 } },
            { day: "2026-05-01", usage: { [GITHUB]: 2 } },
        ];

        await expect(tracker.importUsage(JSON.stringify(duplicateDays))).rejects.toThrow();
        await tracker.whenDownloadsIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({ [DOWNLOAD_HOST]: 9_000_000 });
    });

    test("keeps buffered usage when the database write fails", async () => {
        const tracker = startTracker();
        await bufferVideoRequest(tracker, "5000");
        const duplicateDays = [
            { day: "2026-05-01", usage: { [GITHUB]: 1 } },
            { day: "2026-05-01", usage: { [GITHUB]: 2 } },
        ];

        await expect(tracker.importUsage(JSON.stringify(duplicateDays))).rejects.toThrow();
        await tracker.flush();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({ [YOUTUBE]: 5_000 });
        expect((await getAllWatchHistory())[0]?.videos).toEqual({ [VIDEO_KEY]: 5_000 });
    });
});
