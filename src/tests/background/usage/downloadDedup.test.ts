import { describe, expect, jest, test } from "bun:test";

import { toVideoKey } from "@shared/domain/platformUrl";
import { fakeBrowser } from "@webext-core/fake-browser";

import { getAllSiteUsage, getAllWatchHistory, getDownloadCheckpoints } from "@/db";
import { DOWNLOAD_DEDUP_FINISHED_TTL_MS } from "@/entrypoints/background/usage/downloadReconciler";

import {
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
        await jest.advanceTimersByTimeAsync(0);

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
        await jest.advanceTimersByTimeAsync(0);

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
        await jest.advanceTimersByTimeAsync(0);

        await jest.advanceTimersByTimeAsync(DOWNLOAD_DEDUP_FINISHED_TTL_MS + 1);
        triggerCompletedRequest("7000", {
            tabId: tab.id,
            type: "main_frame",
            url: "https://cdn.example.com/late.zip",
        });
        await jest.advanceTimersByTimeAsync(0);
        await tracker.flush();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://app.example.com")]: 73_000,
            [origin("https://cdn.example.com")]: 11_000,
        });
    });

    test("preserves embedded iframe frameUrl immediately for sub_frame and getFrame-resolved other requests while download tracking is active", async () => {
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
        await jest.advanceTimersByTimeAsync(0);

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

    test("revoking downloads permission clears checkpoints and disables dedup until re-granted", async () => {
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
        await jest.advanceTimersByTimeAsync(0);
        expect(tracker.hasPendingUsage).toBe(true);

        permissions.revoke();

        await tracker.flush();
        await jest.advanceTimersByTimeAsync(0);

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://files.example.com")]: 5_000,
            [origin("https://developers.google.com")]: 9_000,
        });
        expect((await getAllWatchHistory())[0]?.videos).toEqual({
            [toVideoKey("youtube", "bHQqvYy5KYo")]: 9_000,
        });
        expect(await getDownloadCheckpoints()).toEqual([]);

        // While permission is revoked, matching an active-looking download URL is not suppressed
        // (tracking is off), and normal requests count immediately.
        triggerCompletedRequest("4000", {
            tabId: tab.id,
            type: "main_frame",
            url: "https://files.example.com/active.bin",
        });
        await jest.advanceTimersByTimeAsync(0);
        expect(tracker.hasPendingUsage).toBe(true);
        await tracker.flush();

        expect((await getAllSiteUsage())[0]?.usage[origin("https://files.example.com")]).toBe(
            9_000,
        );

        permissions.grant();
        await tracker.whenDownloadsIdle();

        controller.emitCreated(
            makeDownloadItem({
                id: 31,
                referrer: "https://example.com/tracked-again",
                url: "https://example.com/tracked-again",
                finalUrl: "https://example.com/tracked-again",
                bytesReceived: 6_000,
                state: "complete",
            }),
        );
        await tracker.whenDownloadsIdle();

        triggerCompletedRequest("6000", {
            tabId: tab.id,
            type: "main_frame",
            url: "https://example.com/tracked-again",
        });
        await jest.advanceTimersByTimeAsync(0);
        await tracker.flush();

        expect((await getAllSiteUsage())[0]?.usage[origin("https://example.com")]).toBe(6_000);
    });
});
