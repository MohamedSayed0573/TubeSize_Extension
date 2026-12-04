import { describe, expect, jest, test } from "bun:test";

import { toVideoKey } from "@lib/platformUrl";
import { fakeBrowser } from "@webext-core/fake-browser";

import {
    commitDownloadProgress,
    getAllSiteUsage,
    getAllWatchHistory,
    getDownloadCheckpoints,
} from "@/db";
import {
    DOWNLOAD_DEDUP_FINISHED_TTL_MS,
    DOWNLOAD_DEDUP_HOLD_MS,
} from "@/entrypoints/background/usage";

import { fakeWebRequest } from "../../fakeWebRequest";
import {
    DEFAULT_TIME_ISO,
    FakeDownloadsController,
    flushMicrotasks,
    makeCompletedDetails,
    makeDownloadItem,
    origin,
    setupUsageHarness,
    startDownloadTracker,
    triggerCompletedRequest,
} from "./helpers";

const { cleanups } = setupUsageHarness({ fakeTimers: true });

describe("webRequest deduplication and regressions", () => {
    test("skips active and recently-finished downloads (including redirects) without suppressing XHR or expired repeats", async () => {
        const { controller, tracker } = startDownloadTracker(cleanups);
        await tracker.whenDownloadsIdle();

        const tab = await fakeBrowser.tabs.create({ url: "https://app.example.com/page" });

        controller.emitCreated(
            makeDownloadItem({
                id: 20,
                referrer: "https://app.example.com/page",
                url: "https://app.example.com/download",
                finalUrl: "https://app.example.com/download",
                bytesReceived: 0,
            }),
        );
        controller.updateItem(20, { finalUrl: "https://cdn.example.com/final.zip" });
        controller.emitChanged({
            id: 20,
            finalUrl: {
                previous: "https://app.example.com/download",
                current: "https://cdn.example.com/final.zip",
            },
        });
        await tracker.whenDownloadsIdle();

        triggerCompletedRequest("50000", {
            tabId: tab.id,
            type: "main_frame",
            url: "https://cdn.example.com/final.zip",
        });
        triggerCompletedRequest("3000", {
            tabId: tab.id,
            type: "xmlhttprequest",
            url: "https://cdn.example.com/final.zip",
        });
        await flushMicrotasks();

        controller.updateItem(20, { bytesReceived: 50_000, state: "complete" });
        controller.emitChanged({
            id: 20,
            state: { previous: "in_progress", current: "complete" },
        });
        await tracker.whenDownloadsIdle();

        triggerCompletedRequest("4000", {
            tabId: tab.id,
            type: "main_frame",
            url: "https://cdn.example.com/final.zip",
        });
        await flushMicrotasks();

        controller.emitCreated(
            makeDownloadItem({
                id: 25,
                referrer: "https://app.example.com/page",
                url: "https://cdn.example.com/late.zip",
                finalUrl: "https://cdn.example.com/late.zip",
                bytesReceived: 20_000,
                state: "complete",
            }),
        );
        await tracker.whenDownloadsIdle();

        triggerCompletedRequest("20000", {
            tabId: tab.id,
            type: "main_frame",
            url: "https://cdn.example.com/late.zip",
        });
        await flushMicrotasks();

        await jest.advanceTimersByTimeAsync(DOWNLOAD_DEDUP_FINISHED_TTL_MS + 1);
        triggerCompletedRequest("7000", {
            tabId: tab.id,
            type: "main_frame",
            url: "https://cdn.example.com/late.zip",
        });
        await flushMicrotasks();
        await jest.advanceTimersByTimeAsync(DOWNLOAD_DEDUP_HOLD_MS);
        await tracker.flush();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://app.example.com")]: 73_000,
            [origin("https://cdn.example.com")]: 11_000,
        });
    });

    test("cancels held webRequest when downloads.onCreated arrives shortly after (cross-origin and PDFs)", async () => {
        const { controller, tracker } = startDownloadTracker(cleanups);
        await tracker.whenDownloadsIdle();

        await fakeBrowser.tabs.create({ url: "https://app.example.com/docs" });

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                type: "main_frame",
                url: "https://cdn.example.net/manual.pdf",
                responseHeaders: [
                    { name: "Content-Length", value: "40000" },
                    { name: "Content-Type", value: "application/pdf" },
                ],
            }),
        );
        await flushMicrotasks();

        controller.emitCreated(
            makeDownloadItem({
                id: 21,
                referrer: "https://app.example.com/docs",
                url: "https://cdn.example.net/manual.pdf",
                finalUrl: "https://cdn.example.net/manual.pdf",
                mime: "application/pdf",
                bytesReceived: 40_000,
                state: "complete",
            }),
        );
        await tracker.whenDownloadsIdle();
        await jest.advanceTimersByTimeAsync(DOWNLOAD_DEDUP_HOLD_MS);
        await tracker.flush();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://app.example.com")]: 40_000,
        });
    });

    test("cancels held resumed webRequest arriving while handleChanged awaits downloads.search", async () => {
        const controller = new FakeDownloadsController();
        const { tracker } = startDownloadTracker(cleanups, { controller });
        await tracker.whenDownloadsIdle();

        const tab = await fakeBrowser.tabs.create({ url: "https://files.example.com/downloads" });

        controller.emitCreated(
            makeDownloadItem({
                id: 22,
                referrer: "https://files.example.com/downloads",
                url: "https://files.example.com/large.bin",
                finalUrl: "https://files.example.com/large.bin",
                bytesReceived: 30_000,
                canResume: true,
            }),
        );
        await tracker.whenDownloadsIdle();

        controller.updateItem(22, { state: "interrupted", canResume: true });
        controller.emitChanged({
            id: 22,
            state: { previous: "in_progress", current: "interrupted" },
        });
        await tracker.whenDownloadsIdle();

        let releaseSearch!: () => void;
        controller.searchGate = new Promise<void>((resolve) => {
            releaseSearch = resolve;
        });

        controller.updateItem(22, { bytesReceived: 80_000, state: "complete" });
        controller.emitChanged({
            id: 22,
            state: { previous: "interrupted", current: "in_progress" },
        });

        triggerCompletedRequest("50000", {
            tabId: tab.id,
            type: "other",
            statusCode: 206,
            url: "https://files.example.com/large.bin",
        });
        await flushMicrotasks();

        controller.searchGate = undefined;
        releaseSearch();
        await tracker.whenDownloadsIdle();
        await jest.advanceTimersByTimeAsync(DOWNLOAD_DEDUP_HOLD_MS);
        await tracker.flush();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 80_000,
        });
    });

    test("cancels held startup webRequest once hydration discovers a recovered download", async () => {
        const controller = new FakeDownloadsController();
        controller.items.set(
            23,
            makeDownloadItem({
                id: 23,
                referrer: "https://files.example.com/page",
                url: "https://files.example.com/recovered.zip",
                finalUrl: "https://files.example.com/recovered.zip",
                bytesReceived: 90_000,
                state: "complete",
            }),
        );

        await commitDownloadProgress({
            usage: { [origin("https://files.example.com")]: 40_000 },
            upserts: [{ id: 23, startTime: DEFAULT_TIME_ISO, bytesReceived: 40_000 }],
            deletes: [],
        });

        let releaseSearch!: () => void;
        controller.searchGate = new Promise<void>((resolve) => {
            releaseSearch = resolve;
        });

        const { tracker } = startDownloadTracker(cleanups, { controller });
        const tab = await fakeBrowser.tabs.create({ url: "https://files.example.com/page" });

        triggerCompletedRequest("90000", {
            tabId: tab.id,
            type: "main_frame",
            url: "https://files.example.com/recovered.zip",
        });
        await flushMicrotasks();

        controller.searchGate = undefined;
        releaseSearch();
        await tracker.whenDownloadsIdle();
        await jest.advanceTimersByTimeAsync(DOWNLOAD_DEDUP_HOLD_MS);
        await tracker.flush();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 90_000,
        });
    });

    test("holds webRequest across tab close until downloads.onCreated cancels it or hold expires", async () => {
        const { controller, tracker } = startDownloadTracker(cleanups);
        await tracker.whenDownloadsIdle();

        const tab1 = await fakeBrowser.tabs.create({ url: "https://docs.example.com/report.pdf" });
        const tab2 = await fakeBrowser.tabs.create({ url: "https://news.example.com/story" });
        const tab3 = await fakeBrowser.tabs.create({ url: "https://cdn.example.com/popup.zip" });

        triggerCompletedRequest("12000", {
            tabId: tab1.id,
            type: "main_frame",
            url: "https://docs.example.com/report.pdf",
        });
        await flushMicrotasks();
        await jest.advanceTimersByTimeAsync(DOWNLOAD_DEDUP_HOLD_MS);

        controller.emitCreated(
            makeDownloadItem({
                id: 24,
                referrer: "https://docs.example.com/report.pdf",
                url: "https://docs.example.com/report.pdf",
                finalUrl: "https://docs.example.com/report.pdf",
                bytesReceived: 12_000,
                state: "complete",
            }),
        );
        await tracker.whenDownloadsIdle();

        triggerCompletedRequest("15000", {
            tabId: tab3.id,
            type: "main_frame",
            url: "https://cdn.example.com/popup.zip",
        });
        await flushMicrotasks();
        await fakeBrowser.tabs.onRemoved.trigger(tab3.id!, {
            windowId: tab3.windowId ?? 1,
            isWindowClosing: false,
        });
        controller.emitCreated(
            makeDownloadItem({
                id: 26,
                referrer: "https://app.example.com/downloads",
                url: "https://cdn.example.com/popup.zip",
                finalUrl: "https://cdn.example.com/popup.zip",
                bytesReceived: 15_000,
                state: "complete",
            }),
        );
        await tracker.whenDownloadsIdle();

        triggerCompletedRequest("5000", {
            tabId: tab2.id,
            type: "main_frame",
            url: "https://news.example.com/story",
        });
        await flushMicrotasks();
        await fakeBrowser.tabs.onRemoved.trigger(tab2.id!, {
            windowId: tab2.windowId ?? 1,
            isWindowClosing: false,
        });
        await jest.advanceTimersByTimeAsync(DOWNLOAD_DEDUP_HOLD_MS);
        await tracker.flush();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://docs.example.com")]: 24_000,
            [origin("https://app.example.com")]: 15_000,
            [origin("https://news.example.com")]: 5_000,
        });
    });

    test("preserves embedded iframe frameUrl across dedup hold for sub_frame and getFrame-resolved other requests", async () => {
        const getFrame = jest.fn(async () => ({
            documentId: "doc-yt-embed",
            documentLifecycle: "active" as const,
            errorOccurred: false,
            frameType: "sub_frame" as const,
            parentFrameId: 0,
            tabId: 1,
            url: "https://www.youtube.com/embed/bHQqvYy5KYo?enablejsapi=1",
        }));

        const { tracker } = startDownloadTracker(cleanups, {
            deps: { getFrame },
        });
        await tracker.whenDownloadsIdle();

        const tab = await fakeBrowser.tabs.create({ url: "https://developers.google.com/page" });

        triggerCompletedRequest("12000", {
            tabId: tab.id,
            frameId: 5,
            type: "sub_frame",
            url: "https://www.youtube.com/embed/bHQqvYy5KYo",
        });
        triggerCompletedRequest("18000", {
            tabId: tab.id,
            frameId: 7,
            type: "other",
            url: "https://rr1---sn-example.googlevideo.com/videoplayback?id=1",
        });
        await flushMicrotasks();

        expect(tracker.hasPendingUsage).toBe(false);

        await jest.advanceTimersByTimeAsync(DOWNLOAD_DEDUP_HOLD_MS);
        expect(tracker.hasPendingUsage).toBe(true);
        await tracker.flush();

        expect(getFrame).toHaveBeenCalledTimes(1);
        expect(getFrame).toHaveBeenCalledWith({ tabId: tab.id, frameId: 7 });
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://developers.google.com")]: 30_000,
        });
        expect((await getAllWatchHistory())[0]?.videos).toEqual({
            [toVideoKey("youtube", "bHQqvYy5KYo")]: 30_000,
        });
    });

    test("revoking downloads permission immediately releases held requests with frameUrl, clears checkpoints, and bypasses holding until re-granted", async () => {
        const getFrame = jest.fn(async () => ({
            documentId: "doc-yt-revoke",
            documentLifecycle: "active" as const,
            errorOccurred: false,
            frameType: "sub_frame" as const,
            parentFrameId: 0,
            tabId: 1,
            url: "https://www.youtube.com/embed/bHQqvYy5KYo",
        }));

        const { controller, permissions, tracker } = startDownloadTracker(cleanups, {
            deps: { getFrame },
        });
        await tracker.whenDownloadsIdle();

        controller.emitCreated(
            makeDownloadItem({
                id: 30,
                url: "https://files.example.com/active.bin",
                finalUrl: "https://files.example.com/active.bin",
                bytesReceived: 5_000,
            }),
        );
        await tracker.whenDownloadsIdle();
        expect(await getDownloadCheckpoints()).toHaveLength(1);

        const tab = await fakeBrowser.tabs.create({ url: "https://developers.google.com/article" });

        triggerCompletedRequest("9000", {
            tabId: tab.id,
            frameId: 7,
            type: "other",
            url: "https://cdn.example.com/media.mp4",
        });
        await flushMicrotasks();
        expect(tracker.hasPendingUsage).toBe(false);

        permissions.revoke();

        expect(tracker.hasPendingUsage).toBe(true);
        expect(tracker.activeDownloadCount).toBe(0);
        expect(tracker.isDownloadPolling).toBe(false);

        await tracker.flush();
        await flushMicrotasks(12);

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 5_000,
            [origin("https://developers.google.com")]: 9_000,
        });
        expect((await getAllWatchHistory())[0]?.videos).toEqual({
            [toVideoKey("youtube", "bHQqvYy5KYo")]: 9_000,
        });
        expect(await getDownloadCheckpoints()).toEqual([]);

        triggerCompletedRequest("4000", {
            tabId: tab.id,
            type: "main_frame",
            url: "https://example.com/next",
        });
        await flushMicrotasks();
        expect(tracker.hasPendingUsage).toBe(true);
        await tracker.flush();

        expect((await getAllSiteUsage())[0]?.usage[origin("https://example.com")]).toBe(4_000);

        permissions.grant();
        await tracker.whenDownloadsIdle();

        triggerCompletedRequest("6000", {
            tabId: tab.id,
            type: "main_frame",
            url: "https://example.com/held-again",
        });
        await flushMicrotasks();
        expect(tracker.hasPendingUsage).toBe(false);

        controller.emitCreated(
            makeDownloadItem({
                id: 31,
                referrer: "https://example.com/held-again",
                url: "https://example.com/held-again",
                finalUrl: "https://example.com/held-again",
                bytesReceived: 6_000,
                state: "complete",
            }),
        );
        await tracker.whenDownloadsIdle();
        await jest.advanceTimersByTimeAsync(DOWNLOAD_DEDUP_HOLD_MS);
        await tracker.flush();

        expect((await getAllSiteUsage())[0]?.usage[origin("https://example.com")]).toBe(10_000);
    });
});
