import { describe, expect, jest, spyOn, test } from "bun:test";

import {
    clearDownloadCheckpoints,
    commitDownloadProgress,
    getAllSiteUsage,
    getDownloadCheckpoints,
} from "@/db";
import { DOWNLOAD_POLL_INTERVAL_MS } from "@/entrypoints/background/downloadTracker";

import {
    DEFAULT_TIME_ISO,
    FakeDownloadsController,
    makeDownloadItem,
    origin,
    setupDownloadTrackerHarness,
} from "./helpers";

const { cleanups, createTestHarness } = setupDownloadTrackerHarness();

describe("createDownloadTracker recovery and retries", () => {
    test("resumes from IndexedDB checkpoints across SW restart and baselines unknown pre-existing downloads", async () => {
        const controller = new FakeDownloadsController();
        controller.items.set(
            10,
            makeDownloadItem({
                id: 10,
                url: "https://files.example.com/active.iso",
                finalUrl: "https://files.example.com/active.iso",
                bytesReceived: 80_000,
                state: "in_progress",
            }),
        );
        controller.items.set(
            11,
            makeDownloadItem({
                id: 11,
                url: "https://files.example.com/finished-while-asleep.zip",
                finalUrl: "https://files.example.com/finished-while-asleep.zip",
                bytesReceived: 50_000,
                state: "complete",
            }),
        );
        controller.items.set(
            12,
            makeDownloadItem({
                id: 12,
                url: "https://other.example.com/preexisting.bin",
                finalUrl: "https://other.example.com/preexisting.bin",
                bytesReceived: 200_000,
                state: "in_progress",
            }),
        );

        await commitDownloadProgress({
            usage: { [origin("https://files.example.com")]: 60_000 },
            upserts: [
                { id: 10, startTime: DEFAULT_TIME_ISO, bytesReceived: 30_000 },
                { id: 11, startTime: DEFAULT_TIME_ISO, bytesReceived: 30_000 },
            ],
            deletes: [],
        });

        const { tracker } = createTestHarness({ controller });
        await tracker.whenIdle();

        expect(tracker.activeCount).toBe(2);
        expect(tracker.isPolling).toBe(true);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 130_000,
        });
        expect(await getDownloadCheckpoints()).toEqual([
            { id: 10, startTime: DEFAULT_TIME_ISO, bytesReceived: 80_000 },
            { id: 12, startTime: DEFAULT_TIME_ISO, bytesReceived: 200_000 },
        ]);

        controller.updateItem(12, { bytesReceived: 225_000, state: "complete" });
        controller.emitChanged({
            id: 12,
            state: { previous: "in_progress", current: "complete" },
        });
        await tracker.whenIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 130_000,
            [origin("https://other.example.com")]: 25_000,
        });
    });

    test("preserves checkpoints on transient commit failure and commits full delta on next poll", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        let failOnce = false;
        const { controller, tracker } = createTestHarness({
            trackerDeps: {
                commitProgress: async (batch) => {
                    if (failOnce) {
                        failOnce = false;
                        throw new Error("transient idb error");
                    }
                    await commitDownloadProgress(batch);
                },
            },
        });
        await tracker.whenIdle();

        controller.emitCreated(
            makeDownloadItem({
                id: 13,
                url: "https://files.example.com/retry.bin",
                finalUrl: "https://files.example.com/retry.bin",
                bytesReceived: 10_000,
            }),
        );
        await tracker.whenIdle();

        failOnce = true;
        controller.updateItem(13, { bytesReceived: 25_000 });
        await jest.advanceTimersByTimeAsync(DOWNLOAD_POLL_INTERVAL_MS);
        await tracker.whenIdle();

        controller.updateItem(13, { bytesReceived: 40_000 });
        await jest.advanceTimersByTimeAsync(DOWNLOAD_POLL_INTERVAL_MS);
        await tracker.whenIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 40_000,
        });
    });

    test("retries new downloads from zero baseline when the initial commit fails and later completes", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        let failOnce = true;
        const { controller, tracker } = createTestHarness({
            trackerDeps: {
                commitProgress: async (batch) => {
                    if (failOnce) {
                        failOnce = false;
                        throw new Error("initial idb failure");
                    }
                    await commitDownloadProgress(batch);
                },
            },
        });
        await tracker.whenIdle();

        controller.emitCreated(
            makeDownloadItem({
                id: 14,
                url: "https://files.example.com/initial-fail.bin",
                finalUrl: "https://files.example.com/initial-fail.bin",
                bytesReceived: 12_000,
            }),
        );
        await tracker.whenIdle();

        expect(tracker.isPolling).toBe(true);
        expect(await getAllSiteUsage()).toEqual([]);

        controller.updateItem(14, { bytesReceived: 30_000, state: "complete" });
        controller.emitChanged({
            id: 14,
            state: { previous: "in_progress", current: "complete" },
        });
        await tracker.whenIdle();

        expect(tracker.isPolling).toBe(false);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 30_000,
        });
        expect(await getDownloadCheckpoints()).toEqual([]);
    });

    test("retries new downloads from zero baseline on next poll when the initial commit fails without further events", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        let failOnce = true;
        const { controller, tracker } = createTestHarness({
            trackerDeps: {
                commitProgress: async (batch) => {
                    if (failOnce) {
                        failOnce = false;
                        throw new Error("initial idb failure");
                    }
                    await commitDownloadProgress(batch);
                },
            },
        });
        await tracker.whenIdle();

        controller.emitCreated(
            makeDownloadItem({
                id: 15,
                url: "https://files.example.com/already-complete.bin",
                finalUrl: "https://files.example.com/already-complete.bin",
                bytesReceived: 18_000,
                state: "complete",
            }),
        );
        await tracker.whenIdle();

        expect(tracker.isPolling).toBe(true);
        expect(await getAllSiteUsage()).toEqual([]);

        await jest.advanceTimersByTimeAsync(DOWNLOAD_POLL_INTERVAL_MS);
        await tracker.whenIdle();

        expect(tracker.isPolling).toBe(false);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 18_000,
        });
        expect(await getDownloadCheckpoints()).toEqual([]);
    });

    test("retries startup hydration after transient load or search failure without overwriting newer checkpoints", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        const controller = new FakeDownloadsController();
        controller.items.set(
            16,
            makeDownloadItem({
                id: 16,
                url: "https://files.example.com/startup-retry.bin",
                finalUrl: "https://files.example.com/startup-retry.bin",
                bytesReceived: 80_000,
                state: "in_progress",
            }),
        );

        await commitDownloadProgress({
            usage: { [origin("https://files.example.com")]: 30_000 },
            upserts: [{ id: 16, startTime: DEFAULT_TIME_ISO, bytesReceived: 30_000 }],
            deletes: [],
        });

        let failLoadOnce = true;
        let failSearchOnce = true;
        const originalSearch = controller.api.search;
        controller.api.search = async (query) => {
            if (failSearchOnce && query.state === "in_progress") {
                failSearchOnce = false;
                throw new Error("transient search failure");
            }
            return originalSearch(query);
        };

        const { tracker } = createTestHarness({
            controller,
            trackerDeps: {
                loadCheckpoints: async () => {
                    if (failLoadOnce) {
                        failLoadOnce = false;
                        throw new Error("transient load failure");
                    }
                    return getDownloadCheckpoints();
                },
            },
        });
        await tracker.whenIdle();
        expect(tracker.isPolling).toBe(false);

        await jest.advanceTimersByTimeAsync(DOWNLOAD_POLL_INTERVAL_MS);
        await tracker.whenIdle();
        await jest.advanceTimersByTimeAsync(DOWNLOAD_POLL_INTERVAL_MS);
        await tracker.whenIdle();

        expect(tracker.isPolling).toBe(true);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 80_000,
        });
        expect(await getDownloadCheckpoints()).toEqual([
            { id: 16, startTime: DEFAULT_TIME_ISO, bytesReceived: 80_000 },
        ]);
    });

    test("disposing mid-search skips stale commits and clearDownloadCheckpoints excludes disabled-period bytes on restart", async () => {
        const controller = new FakeDownloadsController();
        const { tracker } = createTestHarness({
            controller,
        });
        await tracker.whenIdle();

        controller.emitCreated(
            makeDownloadItem({
                id: 50,
                url: "https://files.example.com/large.iso",
                finalUrl: "https://files.example.com/large.iso",
                bytesReceived: 10_000,
                state: "in_progress",
            }),
        );
        await tracker.whenIdle();

        let releaseSearch!: () => void;
        controller.searchGate = new Promise<void>((resolve) => {
            releaseSearch = resolve;
        });
        const searchEntered = new Promise<void>((resolve) => {
            controller.onSearchBlocked = resolve;
        });

        controller.updateItem(50, { bytesReceived: 40_000, state: "in_progress" });
        controller.emitChanged({
            id: 50,
            state: { previous: "in_progress", current: "in_progress" },
        });
        await searchEntered;
        controller.onSearchBlocked = undefined;

        tracker.dispose();
        controller.searchGate = undefined;
        releaseSearch();
        await tracker.whenIdle();
        await clearDownloadCheckpoints();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 10_000,
        });
        expect(await getDownloadCheckpoints()).toEqual([]);

        const restarted = createTestHarness({
            controller,
        }).tracker;
        await restarted.whenIdle();

        controller.updateItem(50, { bytesReceived: 55_000, state: "complete" });
        controller.emitChanged({
            id: 50,
            state: { previous: "in_progress", current: "complete" },
        });
        await restarted.whenIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 25_000,
        });
    });
});
