import { describe, expect, jest, spyOn, test } from "bun:test";

import { commitDownloadProgress, getAllSiteUsage, getDownloadCheckpoints } from "@/db";
import { DOWNLOAD_POLL_INTERVAL_MS } from "@/entrypoints/background/usage";

import {
    DEFAULT_TIME_ISO,
    FakeDownloadsController,
    FakePermissionsController,
    flushMicrotasks,
    makeDownloadItem,
    origin,
    setupUsageHarness,
    startDownloadTracker,
} from "./helpers";

const { cleanups } = setupUsageHarness({ fakeTimers: true });

describe("download recovery, retries, and disposal", () => {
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

        const { tracker } = startDownloadTracker(cleanups, { controller });
        await tracker.whenDownloadsIdle();

        expect(tracker.activeDownloadCount).toBe(2);
        expect(tracker.isDownloadPolling).toBe(true);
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
        await tracker.whenDownloadsIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 130_000,
            [origin("https://other.example.com")]: 25_000,
        });
    });

    test("preserves checkpoints on transient commitDownloadProgress failure and commits full delta on next poll", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        let failOnce = false;
        const { controller, tracker } = startDownloadTracker(cleanups, {
            deps: {
                commitDownloadProgress: async (batch) => {
                    if (failOnce) {
                        failOnce = false;
                        throw new Error("transient idb error");
                    }
                    await commitDownloadProgress(batch);
                },
            },
        });
        await tracker.whenDownloadsIdle();

        controller.emitCreated(
            makeDownloadItem({
                id: 13,
                url: "https://files.example.com/retry.bin",
                finalUrl: "https://files.example.com/retry.bin",
                bytesReceived: 10_000,
            }),
        );
        await tracker.whenDownloadsIdle();

        failOnce = true;
        controller.updateItem(13, { bytesReceived: 25_000 });
        await jest.advanceTimersByTimeAsync(DOWNLOAD_POLL_INTERVAL_MS);
        await tracker.whenDownloadsIdle();

        controller.updateItem(13, { bytesReceived: 40_000 });
        await jest.advanceTimersByTimeAsync(DOWNLOAD_POLL_INTERVAL_MS);
        await tracker.whenDownloadsIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 40_000,
        });
    });

    test("retries new downloads from zero baseline when initial commit fails (on complete and on next poll)", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        let failCount = 1;
        const { controller, tracker } = startDownloadTracker(cleanups, {
            deps: {
                commitDownloadProgress: async (batch) => {
                    if (failCount > 0) {
                        failCount -= 1;
                        throw new Error("initial idb failure");
                    }
                    await commitDownloadProgress(batch);
                },
            },
        });
        await tracker.whenDownloadsIdle();

        controller.emitCreated(
            makeDownloadItem({
                id: 14,
                url: "https://files.example.com/initial-fail.bin",
                finalUrl: "https://files.example.com/initial-fail.bin",
                bytesReceived: 12_000,
            }),
        );
        await tracker.whenDownloadsIdle();

        expect(tracker.isDownloadPolling).toBe(true);
        expect(await getAllSiteUsage()).toEqual([]);

        controller.updateItem(14, { bytesReceived: 30_000, state: "complete" });
        controller.emitChanged({
            id: 14,
            state: { previous: "in_progress", current: "complete" },
        });
        await tracker.whenDownloadsIdle();

        expect(tracker.isDownloadPolling).toBe(false);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 30_000,
        });
        expect(await getDownloadCheckpoints()).toEqual([]);

        failCount = 1;
        controller.emitCreated(
            makeDownloadItem({
                id: 15,
                url: "https://files.example.com/already-complete.bin",
                finalUrl: "https://files.example.com/already-complete.bin",
                bytesReceived: 18_000,
                state: "complete",
            }),
        );
        await tracker.whenDownloadsIdle();

        expect(tracker.isDownloadPolling).toBe(true);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 30_000,
        });

        await jest.advanceTimersByTimeAsync(DOWNLOAD_POLL_INTERVAL_MS);
        await tracker.whenDownloadsIdle();

        expect(tracker.isDownloadPolling).toBe(false);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 48_000,
        });
        expect(await getDownloadCheckpoints()).toEqual([]);
    });

    test("retries startup hydration after transient loadCheckpoints or downloads.search failure without overwriting newer checkpoints", async () => {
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

        const { tracker } = startDownloadTracker(cleanups, {
            controller,
            deps: {
                loadCheckpoints: async () => {
                    if (failLoadOnce) {
                        failLoadOnce = false;
                        throw new Error("transient load failure");
                    }
                    return getDownloadCheckpoints();
                },
            },
        });
        await tracker.whenDownloadsIdle();
        expect(tracker.isDownloadPolling).toBe(false);

        await jest.advanceTimersByTimeAsync(DOWNLOAD_POLL_INTERVAL_MS);
        await tracker.whenDownloadsIdle();
        await jest.advanceTimersByTimeAsync(DOWNLOAD_POLL_INTERVAL_MS);
        await tracker.whenDownloadsIdle();

        expect(tracker.isDownloadPolling).toBe(true);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 80_000,
        });
        expect(await getDownloadCheckpoints()).toEqual([
            { id: 16, startTime: DEFAULT_TIME_ISO, bytesReceived: 80_000 },
        ]);
    });

    test("disposing mid-search skips stale commits and revoking optional permission clears checkpoints so disabled-period bytes are excluded", async () => {
        const controller = new FakeDownloadsController();
        const permissions = new FakePermissionsController(true);
        const { tracker, stop } = startDownloadTracker(cleanups, { controller, permissions });
        await tracker.whenDownloadsIdle();

        controller.emitCreated(
            makeDownloadItem({
                id: 50,
                url: "https://files.example.com/large.iso",
                finalUrl: "https://files.example.com/large.iso",
                bytesReceived: 10_000,
                state: "in_progress",
            }),
        );
        await tracker.whenDownloadsIdle();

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

        stop();
        controller.searchGate = undefined;
        releaseSearch();
        await tracker.whenDownloadsIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 10_000,
        });
        expect(await getDownloadCheckpoints()).toEqual([
            { id: 50, startTime: DEFAULT_TIME_ISO, bytesReceived: 10_000 },
        ]);

        const { tracker: restarted } = startDownloadTracker(cleanups, { controller, permissions });
        await restarted.whenDownloadsIdle();
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 40_000,
        });

        permissions.revoke();
        await flushMicrotasks(12);
        expect(await getDownloadCheckpoints()).toEqual([]);

        controller.updateItem(50, { bytesReceived: 55_000, state: "in_progress" });
        permissions.grant();
        await restarted.whenDownloadsIdle();

        controller.updateItem(50, { bytesReceived: 70_000, state: "complete" });
        controller.emitChanged({
            id: 50,
            state: { previous: "in_progress", current: "complete" },
        });
        await restarted.whenDownloadsIdle();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 55_000,
        });
    });
});
