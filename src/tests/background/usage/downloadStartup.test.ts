import { describe, expect, jest, spyOn, test } from "bun:test";

import { getAllSiteUsage, getDownloadCheckpoints } from "@/db";
import {
    createDownloadTracker,
    DOWNLOAD_POLL_INTERVAL_MS,
    MAX_HYDRATE_ATTEMPTS,
} from "@/entrypoints/background/usage/downloadTracker";

import {
    DEFAULT_TIME_ISO,
    expectDownloadedOnly,
    FakeDownloadsController,
    FakePermissionsController,
    makeDownloadItem,
    origin,
    setupUsageHarness,
    startDownloadTracker,
} from "./helpers";

const { cleanups } = setupUsageHarness({ fakeTimers: true });

const DOWNLOAD_HOST = origin("https://cdn.example.com");

function silenceConsoleError() {
    const spy = spyOn(console, "error").mockImplementation(() => {});
    cleanups.push(() => spy.mockRestore());
}

describe("download tracking startup", () => {
    test("counts a download that starts before the permission check answers", async () => {
        const { controller, tracker } = startDownloadTracker(cleanups);
        controller.emitCreated(makeDownloadItem({ id: 1, bytesReceived: 40_000 }));
        await tracker.whenDownloadsIdle();

        await expectDownloadedOnly({ [DOWNLOAD_HOST]: 40_000 });
    });

    test("counts nothing when the permission is denied", async () => {
        const { controller, tracker } = startDownloadTracker(cleanups, {
            permissions: new FakePermissionsController(false),
        });
        await tracker.whenDownloadsIdle();
        controller.emitCreated(makeDownloadItem({ id: 1, bytesReceived: 40_000 }));
        await tracker.whenDownloadsIdle();

        expect(await getAllSiteUsage()).toEqual([]);
        expect(await getDownloadCheckpoints()).toEqual([]);
    });

    test("recovers running downloads when the first browser query fails", async () => {
        silenceConsoleError();
        const controller = new FakeDownloadsController();
        controller.items.set(1, makeDownloadItem({ id: 1, bytesReceived: 40_000 }));
        const search = controller.api.search;
        let shouldFail = true;
        controller.api.search = (query) => {
            if (!shouldFail) return search(query);
            shouldFail = false;
            return Promise.reject(new Error("downloads unavailable"));
        };

        const { tracker } = startDownloadTracker(cleanups, { controller });
        await tracker.whenDownloadsIdle();
        await jest.advanceTimersByTimeAsync(DOWNLOAD_POLL_INTERVAL_MS);
        await tracker.whenDownloadsIdle();

        expect(await getDownloadCheckpoints()).toEqual([
            { id: 1, startTime: DEFAULT_TIME_ISO, bytesReceived: 40_000 },
        ]);
    });

    test("stops asking the browser when every query fails and nothing is downloading", async () => {
        silenceConsoleError();
        const controller = new FakeDownloadsController();
        let queries = 0;
        controller.api.search = () => {
            queries += 1;
            return Promise.reject(new Error("downloads unavailable"));
        };

        const { tracker } = startDownloadTracker(cleanups, { controller });
        await tracker.whenDownloadsIdle();
        await jest.advanceTimersByTimeAsync(60 * DOWNLOAD_POLL_INTERVAL_MS);

        expect(queries).toBe(MAX_HYDRATE_ATTEMPTS);
    });

    test("tries again when a storage read throws at startup", async () => {
        silenceConsoleError();
        const controller = new FakeDownloadsController();
        controller.items.set(1, makeDownloadItem({ id: 1, bytesReceived: 40_000 }));
        const isTrackingEnabled = jest
            .fn(() => true)
            .mockImplementationOnce(() => {
                throw new Error("storage unavailable");
            });
        const downloadTracker = createDownloadTracker({
            downloads: controller.api,
            isTrackingEnabled,
        });
        cleanups.push(() => downloadTracker.dispose());

        await downloadTracker.whenIdle();
        await jest.advanceTimersByTimeAsync(DOWNLOAD_POLL_INTERVAL_MS);
        await downloadTracker.whenIdle();

        expect(await getDownloadCheckpoints()).toHaveLength(1);
    });
});
