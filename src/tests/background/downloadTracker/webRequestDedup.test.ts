import { describe, expect, jest, test } from "bun:test";

import { fakeBrowser } from "@webext-core/fake-browser";

import { commitDownloadProgress, getAllSiteUsage } from "@/db";
import {
    DOWNLOAD_DEDUP_FINISHED_TTL_MS,
    DOWNLOAD_DEDUP_HOLD_MS,
    createDownloadDedup,
    isAttachmentNavigation,
} from "@/entrypoints/background/downloadDedup";
import { createUsageIngestion } from "@/entrypoints/background/usageIngestion";
import {
    isCountableRequest,
    setupTrackUsage,
    trackRequest,
} from "@/entrypoints/background/usageTracker";

import {
    DEFAULT_TIME_ISO,
    FakeDownloadsController,
    makeDownloadItem,
    makeWebRequestDetails,
    origin,
    setupDownloadTrackerHarness,
} from "./helpers";

const { cleanups, createTestHarness } = setupDownloadTrackerHarness();

describe("webRequest deduplication", () => {
    test("skips Content-Disposition: attachment on frames while keeping XHR and inline navigations", () => {
        const attachmentHeaders = [
            { name: "Content-Disposition", value: 'attachment; filename="archive.zip"' },
        ];
        expect(
            isAttachmentNavigation(
                makeWebRequestDetails({ type: "main_frame", responseHeaders: attachmentHeaders }),
            ),
        ).toBe(true);
        expect(
            isCountableRequest(
                makeWebRequestDetails({ type: "sub_frame", responseHeaders: attachmentHeaders }),
            ),
        ).toBe(false);
        expect(
            isCountableRequest(
                makeWebRequestDetails({ type: "other", responseHeaders: attachmentHeaders }),
            ),
        ).toBe(false);
        expect(
            isCountableRequest(
                makeWebRequestDetails({
                    type: "xmlhttprequest",
                    responseHeaders: attachmentHeaders,
                }),
            ),
        ).toBe(true);
        expect(
            isCountableRequest(
                makeWebRequestDetails({
                    type: "main_frame",
                    responseHeaders: [{ name: "Content-Disposition", value: "inline" }],
                }),
            ),
        ).toBe(true);
    });

    test("skips active and recently-finished downloads (including redirects) without suppressing XHR or expired repeats", async () => {
        const { controller, dedup, ingestion, tracker } = createTestHarness();
        await tracker.whenIdle();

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
        await tracker.whenIdle();

        await trackRequest(
            ingestion,
            makeWebRequestDetails({
                tabId: tab.id,
                type: "main_frame",
                url: "https://cdn.example.com/final.zip",
                responseHeaders: [{ name: "Content-Length", value: "50000" }],
            }),
            dedup,
        );
        await trackRequest(
            ingestion,
            makeWebRequestDetails({
                tabId: tab.id,
                type: "xmlhttprequest",
                url: "https://cdn.example.com/final.zip",
                responseHeaders: [{ name: "Content-Length", value: "3000" }],
            }),
            dedup,
        );

        controller.updateItem(20, { bytesReceived: 50_000, state: "complete" });
        controller.emitChanged({
            id: 20,
            state: { previous: "in_progress", current: "complete" },
        });
        await tracker.whenIdle();

        // Download 20 already suppressed its own webRequest while active, so a separate
        // navigation to the same URL right after completion is counted normally.
        await trackRequest(
            ingestion,
            makeWebRequestDetails({
                tabId: tab.id,
                type: "main_frame",
                url: "https://cdn.example.com/final.zip",
                responseHeaders: [{ name: "Content-Length", value: "4000" }],
            }),
            dedup,
        );

        // Download 25 completes before its own webRequest.onCompleted arrives; the
        // recently-finished entry suppresses that late completion once, then expires.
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
        await tracker.whenIdle();

        await trackRequest(
            ingestion,
            makeWebRequestDetails({
                tabId: tab.id,
                type: "main_frame",
                url: "https://cdn.example.com/late.zip",
                responseHeaders: [{ name: "Content-Length", value: "20000" }],
            }),
            dedup,
        );

        await jest.advanceTimersByTimeAsync(DOWNLOAD_DEDUP_FINISHED_TTL_MS + 1);
        await trackRequest(
            ingestion,
            makeWebRequestDetails({
                tabId: tab.id,
                type: "main_frame",
                url: "https://cdn.example.com/late.zip",
                responseHeaders: [{ name: "Content-Length", value: "7000" }],
            }),
            dedup,
        );
        await jest.advanceTimersByTimeAsync(DOWNLOAD_DEDUP_HOLD_MS);
        await ingestion.flush();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://app.example.com")]: 73_000,
            [origin("https://cdn.example.com")]: 11_000,
        });
    });

    test("cancels held webRequest when downloads.onCreated arrives shortly after (cross-origin and Download PDFs)", async () => {
        const { controller, dedup, ingestion, tracker } = createTestHarness();
        await tracker.whenIdle();

        const tab = await fakeBrowser.tabs.create({ url: "https://app.example.com/docs" });

        await trackRequest(
            ingestion,
            makeWebRequestDetails({
                tabId: tab.id,
                type: "main_frame",
                url: "https://cdn.example.net/manual.pdf",
                responseHeaders: [
                    { name: "Content-Length", value: "40000" },
                    { name: "Content-Type", value: "application/pdf" },
                ],
            }),
            dedup,
        );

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
        await tracker.whenIdle();
        await jest.advanceTimersByTimeAsync(DOWNLOAD_DEDUP_HOLD_MS);
        await ingestion.flush();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://app.example.com")]: 40_000,
        });
    });

    test("cancels held resumed webRequest arriving while handleChanged awaits downloads.search", async () => {
        const controller = new FakeDownloadsController();
        const { dedup, ingestion, tracker } = createTestHarness({
            controller,
        });
        await tracker.whenIdle();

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
        await tracker.whenIdle();

        controller.updateItem(22, { state: "interrupted", canResume: true });
        controller.emitChanged({
            id: 22,
            state: { previous: "in_progress", current: "interrupted" },
        });
        await tracker.whenIdle();

        let releaseSearch!: () => void;
        controller.searchGate = new Promise<void>((resolve) => {
            releaseSearch = resolve;
        });

        controller.updateItem(22, { bytesReceived: 80_000, state: "complete" });
        controller.emitChanged({
            id: 22,
            state: { previous: "interrupted", current: "in_progress" },
        });

        await trackRequest(
            ingestion,
            makeWebRequestDetails({
                tabId: tab.id,
                type: "other",
                statusCode: 206,
                url: "https://files.example.com/large.bin",
                responseHeaders: [{ name: "Content-Length", value: "50000" }],
            }),
            dedup,
        );

        controller.searchGate = undefined;
        releaseSearch();
        await tracker.whenIdle();
        await jest.advanceTimersByTimeAsync(DOWNLOAD_DEDUP_HOLD_MS);
        await ingestion.flush();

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

        const { dedup, ingestion, tracker } = createTestHarness({
            controller,
        });
        const tab = await fakeBrowser.tabs.create({ url: "https://files.example.com/page" });

        await trackRequest(
            ingestion,
            makeWebRequestDetails({
                tabId: tab.id,
                type: "main_frame",
                url: "https://files.example.com/recovered.zip",
                responseHeaders: [{ name: "Content-Length", value: "90000" }],
            }),
            dedup,
        );

        controller.searchGate = undefined;
        releaseSearch();
        await tracker.whenIdle();
        await jest.advanceTimersByTimeAsync(DOWNLOAD_DEDUP_HOLD_MS);
        await ingestion.flush();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 90_000,
        });
    });

    test("holds webRequest across tab close until downloads.onCreated cancels it or hold expires", async () => {
        const { controller, dedup, ingestion, tracker } = createTestHarness();
        await tracker.whenIdle();

        const teardown = setupTrackUsage(ingestion, dedup);
        cleanups.push(teardown);

        const tab1 = await fakeBrowser.tabs.create({ url: "https://docs.example.com/report.pdf" });
        const tab2 = await fakeBrowser.tabs.create({ url: "https://news.example.com/story" });
        const tab3 = await fakeBrowser.tabs.create({ url: "https://cdn.example.com/popup.zip" });

        // Normal navigation releases after hold expires; a later download counts separately.
        await trackRequest(
            ingestion,
            makeWebRequestDetails({
                tabId: tab1.id,
                type: "main_frame",
                url: "https://docs.example.com/report.pdf",
                responseHeaders: [{ name: "Content-Length", value: "12000" }],
            }),
            dedup,
        );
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
        await tracker.whenIdle();

        // Closing a download tab before downloads.onCreated does not prematurely flush & double-count.
        await trackRequest(
            ingestion,
            makeWebRequestDetails({
                tabId: tab3.id,
                type: "main_frame",
                url: "https://cdn.example.com/popup.zip",
                responseHeaders: [{ name: "Content-Length", value: "15000" }],
            }),
            dedup,
        );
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
        await tracker.whenIdle();

        // Closing a normal tab still releases its held navigation once the hold timer expires.
        await trackRequest(
            ingestion,
            makeWebRequestDetails({
                tabId: tab2.id,
                type: "main_frame",
                url: "https://news.example.com/story",
                responseHeaders: [{ name: "Content-Length", value: "5000" }],
            }),
            dedup,
        );
        await fakeBrowser.tabs.onRemoved.trigger(tab2.id!, {
            windowId: tab2.windowId ?? 1,
            isWindowClosing: false,
        });
        await jest.advanceTimersByTimeAsync(DOWNLOAD_DEDUP_HOLD_MS);
        await ingestion.flush();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://docs.example.com")]: 24_000,
            [origin("https://app.example.com")]: 15_000,
            [origin("https://news.example.com")]: 5_000,
        });
    });

    test("setActive(false) releases held webRequests immediately and bypasses holding while inactive", async () => {
        const ingestion = createUsageIngestion();
        const dedup = createDownloadDedup((tabUrl, bytes) => {
            ingestion.bufferTabUsage(tabUrl, bytes);
        });
        cleanups.push(() => dedup.dispose());

        const tab = await fakeBrowser.tabs.create({ url: "https://example.com/page" });
        await trackRequest(
            ingestion,
            makeWebRequestDetails({
                tabId: tab.id,
                type: "main_frame",
                url: "https://example.com/page",
                responseHeaders: [{ name: "Content-Length", value: "9000" }],
            }),
            dedup,
        );
        await ingestion.flush();
        expect(await getAllSiteUsage()).toEqual([]);

        dedup.setActive(false);
        await trackRequest(
            ingestion,
            makeWebRequestDetails({
                tabId: tab.id,
                type: "main_frame",
                url: "https://example.com/next",
                responseHeaders: [{ name: "Content-Length", value: "4000" }],
            }),
            dedup,
        );
        await ingestion.flush();
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://example.com")]: 13_000,
        });
    });
});
