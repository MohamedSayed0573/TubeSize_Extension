import { describe, expect, jest, spyOn, test } from "bun:test";

import { toVideoKey } from "@lib/platformUrl";
import { waitFor } from "@testing-library/dom";
import { fakeBrowser } from "@webext-core/fake-browser";

import { addSiteUsage, getAllSiteUsage, getAllWatchHistory } from "@/db";
import { USAGE_FLUSH_INTERVAL_MS, createUsageTracker } from "@/entrypoints/background/usage";

import { fakeWebRequest } from "../../fakeWebRequest";
import { flushMacrotask, makeCompletedDetails, origin, setupUsageHarness } from "./helpers";

const { cleanups } = setupUsageHarness();

describe("embedded iframe Watch History attribution", () => {
    test("uses Chromium getFrame with documentId on a cold tracker without prior onBeforeRequest", async () => {
        const recordMetadata = jest.fn(async () => {});
        const getFrame = jest.fn(async (query: chrome.webNavigation.GetFrameDetails) => ({
            documentId: query.documentId ?? "doc-yt",
            documentLifecycle: "active" as const,
            errorOccurred: false,
            frameType: "sub_frame" as const,
            parentFrameId: 0,
            tabId: 1,
            url: "https://www.youtube.com/embed/bHQqvYy5KYo?enablejsapi=1",
        }));

        const tracker = createUsageTracker({
            downloads: null,
            getFrame,
            recordMetadata,
        });
        cleanups.push(tracker.start());

        const tab = await fakeBrowser.tabs.create({
            url: "https://developers.google.com/youtube/iframe_api_reference",
        });

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: tab.id,
                frameId: 7,
                documentId: "doc-yt",
                type: "xmlhttprequest",
                url: "https://rr1---sn-example.googlevideo.com/videoplayback?id=1",
                initiator: "https://www.youtube.com",
                responseHeaders: [{ name: "Content-Length", value: "250000" }],
            }),
        );

        await waitFor(() => {
            expect(tracker.hasPendingUsage).toBe(true);
        });
        await tracker.flush();

        expect(getFrame).toHaveBeenCalledTimes(1);
        expect(getFrame).toHaveBeenCalledWith({ documentId: "doc-yt" });
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://developers.google.com")]: 250_000,
        });
        expect((await getAllWatchHistory())[0]?.videos).toEqual({
            [toVideoKey("youtube", "bHQqvYy5KYo")]: 250_000,
        });
        expect(recordMetadata).toHaveBeenCalledWith(
            { kind: "media", platform: "youtube", mediaId: "bHQqvYy5KYo", isShorts: false },
            "https://youtube.com/watch?v=bHQqvYy5KYo",
        );
    });

    test("falls back to getFrame({ tabId, frameId }) when documentId is omitted for Twitch and Kick embeds", async () => {
        const recordMetadata = jest.fn(async () => {});
        const getFrame = jest.fn(async (query: chrome.webNavigation.GetFrameDetails) => ({
            documentId: query.documentId ?? "doc-frame",
            documentLifecycle: "active" as const,
            errorOccurred: false,
            frameType: "sub_frame" as const,
            parentFrameId: 0,
            tabId: query.tabId ?? 1,
            url:
                query.frameId === 11
                    ? "https://player.twitch.tv/?channel=shroud&parent=blog.example.com"
                    : "https://player.kick.com/xqc",
        }));

        const tracker = createUsageTracker({
            downloads: null,
            getFrame,
            recordMetadata,
        });
        cleanups.push(tracker.start());

        const tab = await fakeBrowser.tabs.create({ url: "https://blog.example.com/post" });

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: tab.id,
                frameId: 11,
                type: "xmlhttprequest",
                url: "https://video-weaver.example.ttvnw.net/seg.ts",
                responseHeaders: [{ name: "Content-Length", value: "5000" }],
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: tab.id,
                frameId: 12,
                type: "xmlhttprequest",
                url: "https://stream.kick.com/seg.ts",
                responseHeaders: [{ name: "Content-Length", value: "4000" }],
            }),
        );

        await waitFor(() => {
            expect(tracker.hasPendingUsage).toBe(true);
        });
        await flushMacrotask();
        await tracker.flush();

        expect(getFrame).toHaveBeenNthCalledWith(1, { tabId: tab.id, frameId: 11 });
        expect(getFrame).toHaveBeenNthCalledWith(2, { tabId: tab.id, frameId: 12 });
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://blog.example.com")]: 9_000,
        });
        expect((await getAllWatchHistory())[0]?.videos).toEqual({
            [toVideoKey("twitch", "shroud")]: 5_000,
            [toVideoKey("kick", "xqc")]: 4_000,
        });
    });

    test("uses Firefox documentUrl and sub_frame document URL without calling getFrame", async () => {
        const recordMetadata = jest.fn(async () => {});
        const getFrame = jest.fn(async () => null);

        const tracker = createUsageTracker({
            downloads: null,
            getFrame,
            recordMetadata,
        });
        cleanups.push(tracker.start());

        const tab = await fakeBrowser.tabs.create({
            url: "https://developers.google.com/youtube/iframe_api_reference",
        });

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: tab.id,
                frameId: 5,
                type: "xmlhttprequest",
                url: "https://rr1---sn-example.googlevideo.com/videoplayback?id=2",
                documentUrl: "https://www.youtube.com/embed/bHQqvYy5KYo?enablejsapi=1",
                responseHeaders: [{ name: "Content-Length", value: "12000" }],
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: tab.id,
                frameId: 6,
                type: "sub_frame",
                url: "https://player.twitch.tv/?channel=shroud&parent=developers.google.com",
                responseHeaders: [{ name: "Content-Length", value: "6000" }],
            }),
        );

        await waitFor(() => {
            expect(tracker.hasPendingUsage).toBe(true);
        });
        await flushMacrotask();
        await tracker.flush();

        expect(getFrame).not.toHaveBeenCalled();
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://developers.google.com")]: 18_000,
        });
        expect((await getAllWatchHistory())[0]?.videos).toEqual({
            [toVideoKey("youtube", "bHQqvYy5KYo")]: 12_000,
            [toVideoKey("twitch", "shroud")]: 6_000,
        });
    });

    test("handles getFrame failures/null gracefully and drops requests from extension iframes", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        const getFrame = jest
            .fn()
            .mockRejectedValueOnce(new Error("No frame with id 3"))
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({
                documentId: "doc-ext",
                documentLifecycle: "active",
                errorOccurred: false,
                frameType: "sub_frame",
                parentFrameId: 0,
                tabId: 1,
                url: "chrome-extension://abcdef/panel.html",
            });

        const tracker = createUsageTracker({
            downloads: null,
            getFrame,
        });
        cleanups.push(tracker.start());

        const tab = await fakeBrowser.tabs.create({ url: "https://example.com/embeds" });

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: tab.id,
                frameId: 3,
                type: "xmlhttprequest",
                url: "https://cdn.example.com/a.js",
                responseHeaders: [{ name: "Content-Length", value: "1500" }],
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: tab.id,
                frameId: 4,
                type: "xmlhttprequest",
                url: "https://cdn.example.com/b.js",
                responseHeaders: [{ name: "Content-Length", value: "2500" }],
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: tab.id,
                frameId: 5,
                type: "xmlhttprequest",
                url: "https://cdn.example.com/from-extension-frame.js",
                responseHeaders: [{ name: "Content-Length", value: "9000" }],
            }),
        );

        await waitFor(() => {
            expect(getFrame).toHaveBeenCalledTimes(3);
        });
        await flushMacrotask();
        await tracker.flush();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://example.com")]: 4_000,
        });
        expect(await getAllWatchHistory()).toEqual([]);
        expect(consoleErrorSpy).not.toHaveBeenCalled();
    });
});

describe("tab close flush, auto-flush, and teardown", () => {
    test("registers webRequest.onCompleted with extraHeaders and flushes pending usage on tab close", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        const tracker = createUsageTracker({ downloads: null });
        cleanups.push(tracker.start());

        expect(fakeWebRequest.onCompleted.hasListeners()).toBe(true);
        expect(fakeWebRequest.onCompleted.getRegistrations()).toEqual([
            {
                filter: { urls: ["<all_urls>"] },
                extraInfoSpec: ["responseHeaders", "extraHeaders"],
            },
        ]);

        const tab = await fakeBrowser.tabs.create({ url: "https://example.com/closing" });
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: tab.id,
                url: "https://cdn.example.net/bundle.js",
                initiator: "https://example.com",
                responseHeaders: [{ name: "Content-Length", value: "15000" }],
            }),
        );
        await waitFor(() => {
            expect(tracker.hasPendingUsage).toBe(true);
        });

        await fakeBrowser.tabs.onRemoved.trigger(tab.id!, {
            windowId: tab.windowId ?? 1,
            isWindowClosing: false,
        });
        await waitFor(async () => {
            expect(await fakeBrowser.action.getBadgeText({})).toBe("15K");
        });

        expect(tracker.hasPendingUsage).toBe(false);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://example.com")]: 15_000,
        });
        expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    test("skips flush on tab close when empty, logs flush errors, detaches on teardown, and drops in-flight tabs.get after teardown", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        const writeSiteUsage = jest.fn(async () => {
            throw new Error("idb unavailable");
        });
        const tracker = createUsageTracker({
            downloads: null,
            writeSiteUsage,
        });
        const stop = tracker.start();
        cleanups.push(stop);

        await fakeBrowser.tabs.onRemoved.trigger(1, {
            windowId: 1,
            isWindowClosing: false,
        });
        await flushMacrotask();
        expect(writeSiteUsage).not.toHaveBeenCalled();

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                type: "main_frame",
                url: "https://example.com/page",
                responseHeaders: [{ name: "Content-Length", value: "4000" }],
            }),
        );
        await waitFor(() => {
            expect(tracker.hasPendingUsage).toBe(true);
        });

        await fakeBrowser.tabs.onRemoved.trigger(1, {
            windowId: 1,
            isWindowClosing: false,
        });
        await waitFor(() => {
            expect(consoleErrorSpy).toHaveBeenCalledWith(
                "Failed to flush usage on tab close:",
                expect.any(Error),
            );
        });
        expect(writeSiteUsage).toHaveBeenCalledTimes(1);

        let resolveTabsGet!: (tab: chrome.tabs.Tab) => void;
        const tabsGetSpy = spyOn(chrome.tabs, "get").mockImplementationOnce(
            () =>
                new Promise<chrome.tabs.Tab>((resolve) => {
                    resolveTabsGet = resolve;
                }),
        );
        cleanups.push(() => tabsGetSpy.mockRestore());

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: 42,
                type: "script",
                url: "https://cdn.example.com/late.js",
                responseHeaders: [{ name: "Content-Length", value: "7000" }],
            }),
        );
        await waitFor(() => {
            expect(tabsGetSpy).toHaveBeenCalledTimes(1);
        });

        stop();
        expect(fakeWebRequest.onCompleted.hasListeners()).toBe(false);

        resolveTabsGet({
            id: 42,
            index: 0,
            pinned: false,
            highlighted: false,
            windowId: 1,
            active: true,
            incognito: false,
            selected: false,
            discarded: false,
            autoDiscardable: true,
            frozen: false,
            lastAccessed: 1_700_000_000_000,
            groupId: -1,
            url: "https://late.example.com/page",
        });
        await flushMacrotask();

        await fakeBrowser.tabs.onRemoved.trigger(2, {
            windowId: 1,
            isWindowClosing: false,
        });
        await flushMacrotask();
        expect(writeSiteUsage).toHaveBeenCalledTimes(1);
        expect(await getAllSiteUsage()).toEqual([]);
    });

    test("auto-flushes on interval, recovers from transient failures, logs errors, and stops on teardown", async () => {
        jest.useFakeTimers();
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        let failOnce = true;
        const tracker = createUsageTracker({
            downloads: null,
            writeSiteUsage: async (batch) => {
                if (failOnce) {
                    failOnce = false;
                    throw new Error("transient failure");
                }
                await addSiteUsage(batch);
            },
        });

        const stop = tracker.start();
        cleanups.push(stop);

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                type: "main_frame",
                url: "https://example.com/auto",
                responseHeaders: [{ name: "Content-Length", value: "3000" }],
            }),
        );
        await jest.advanceTimersByTimeAsync(0);

        await jest.advanceTimersByTimeAsync(USAGE_FLUSH_INTERVAL_MS);
        await jest.advanceTimersByTimeAsync(USAGE_FLUSH_INTERVAL_MS);
        stop();
        jest.useRealTimers();

        await waitFor(async () => {
            expect(await fakeBrowser.action.getBadgeText({})).toBe("3K");
        });
        expect(consoleErrorSpy).toHaveBeenCalledWith("Failed to flush usage:", expect.any(Error));
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://example.com")]: 3_000,
        });
    });
});
