import { describe, expect, spyOn, test } from "bun:test";

import { clearAllUsage } from "@shared/domain/usage";
import { fakeBrowser } from "@webext-core/fake-browser";

import { commitUsageBatch, getAllSiteUsage, getAllWatchHistory } from "@/db";
import { createUsageTracker } from "@/entrypoints/background/usage";

import { waitFor } from "../../waitFor";
import {
    makeDownloadItem,
    setupUsageHarness,
    startDownloadTracker,
    triggerCompletedRequest,
} from "./helpers";

const { cleanups } = setupUsageHarness();

const VIDEO_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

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

describe("clearing usage", () => {
    test("bytes buffered before a clear do not come back on the next flush", async () => {
        const tracker = createUsageTracker({ downloads: null, recordMetadata: async () => {} });
        cleanups.push(tracker.start());
        await bufferVideoRequest(tracker, "5000000");

        await clearAllUsage();
        await tracker.flush();

        expect(await getAllSiteUsage()).toEqual([]);
        expect(await getAllWatchHistory()).toEqual([]);
        expect(await fakeBrowser.action.getBadgeText({})).toBe("");
    });

    test("a flush that fails while a clear is running does not restore old bytes", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());
        const commitGate = Promise.withResolvers<void>();
        let failNextCommit = true;
        const tracker = createUsageTracker({
            downloads: null,
            recordMetadata: async () => {},
            commitUsageBatch: async (batch) => {
                if (failNextCommit) {
                    failNextCommit = false;
                    await commitGate.promise;
                    throw new Error("commit failed");
                }
                return await commitUsageBatch(batch);
            },
        });
        cleanups.push(tracker.start());
        await bufferVideoRequest(tracker, "5000000");

        const failedFlush = tracker.flush().catch(() => {});
        const cleared = clearAllUsage();
        commitGate.resolve();
        await Promise.all([failedFlush, cleared]);
        await tracker.flush();

        expect(await getAllSiteUsage()).toEqual([]);
        expect(await getAllWatchHistory()).toEqual([]);
    });

    test("a flush that commits late does not write old bytes after a clear", async () => {
        const commitGate = Promise.withResolvers<void>();
        const tracker = createUsageTracker({
            downloads: null,
            recordMetadata: async () => {},
            commitUsageBatch: async (batch) => {
                await commitGate.promise;
                return await commitUsageBatch(batch);
            },
        });
        cleanups.push(tracker.start());
        await bufferVideoRequest(tracker, "5000000");

        const lateFlush = tracker.flush();
        const cleared = clearAllUsage();
        await new Promise((resolve) => setTimeout(resolve, 20));
        commitGate.resolve();
        await Promise.all([lateFlush, cleared]);

        expect(await getAllSiteUsage()).toEqual([]);
        expect(await getAllWatchHistory()).toEqual([]);
    });

    test("download bytes received before a clear are not charged after it", async () => {
        const { controller, tracker } = startDownloadTracker(cleanups);
        await tracker.whenDownloadsIdle();
        controller.emitCreated(makeDownloadItem({ id: 1, bytesReceived: 1_000_000 }));
        await tracker.whenDownloadsIdle();
        controller.updateItem(1, { bytesReceived: 9_000_000 });

        await clearAllUsage();
        controller.emitChanged({ id: 1, paused: { current: false } });
        await tracker.whenDownloadsIdle();

        expect(await getAllSiteUsage()).toEqual([]);
    });
});
