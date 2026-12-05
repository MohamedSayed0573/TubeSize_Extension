import { describe, expect, jest, spyOn, test } from "bun:test";

import { toVideoKey } from "@lib/platformUrl";
import {
    evaluateTrackingPolicy,
    parseExcludedSite,
    type TrackingPolicy,
} from "@lib/trackingPolicy";
import { waitFor } from "@testing-library/dom";
import { fakeBrowser } from "@webext-core/fake-browser";

import { addVideoMetadata, getAllSiteUsage, getAllWatchHistory } from "@/db";
import { createUsageTracker, isExtensionUrl } from "@/entrypoints/background/usage";

import { fakeWebRequest } from "../../fakeWebRequest";
import { flushMacrotask, makeCompletedDetails, origin, setupUsageHarness } from "./helpers";

const { cleanups } = setupUsageHarness();

describe("isExtensionUrl", () => {
    test("recognizes chrome-extension and moz-extension URLs and rejects web URLs and undefined", () => {
        expect(isExtensionUrl("chrome-extension://abcdef/dashboard.html")).toBe(true);
        expect(isExtensionUrl("moz-extension://1234-5678/popup.html")).toBe(true);
        expect(isExtensionUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe(false);
        expect(isExtensionUrl(undefined)).toBe(false);
    });
});

describe("webRequest filtering and attribution", () => {
    test("accepts normal tab GET requests with case-insensitive Content-Length and persists on flush", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        const tracker = createUsageTracker({ downloads: null });
        cleanups.push(tracker.start());

        const tab = await fakeBrowser.tabs.create({ url: "https://example.com/article" });
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: tab.id,
                url: "https://cdn.example.net/app.js",
                initiator: "https://example.com",
                responseHeaders: [{ name: "content-length", value: "25000" }],
            }),
        );

        await waitFor(() => {
            expect(tracker.hasPendingUsage).toBe(true);
        });

        await tracker.flush();

        expect(tracker.hasPendingUsage).toBe(false);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://example.com")]: 25_000,
        });
        expect(await getAllWatchHistory()).toEqual([]);
        expect(await fakeBrowser.action.getBadgeText({})).toBe("25K");
        expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    test("ignores tabless, cached, HEAD, extension-originated, extension-tab, and attachment frame requests while keeping XHR attachments and inline frames", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        const tracker = createUsageTracker({ downloads: null });
        cleanups.push(tracker.start());

        const webTab = await fakeBrowser.tabs.create({ url: "https://example.com/page" });
        const chromeTab = await fakeBrowser.tabs.create({
            url: "chrome-extension://abcdef/dashboard.html#/platform/youtube",
        });
        const firefoxTab = await fakeBrowser.tabs.create({
            url: "moz-extension://1234-5678/popup.html#/",
        });

        const attachmentHeaders = [
            { name: "Content-Disposition", value: 'attachment; filename="archive.zip"' },
            { name: "Content-Length", value: "5000" },
        ];

        const ignoredRequests = [
            makeCompletedDetails({
                tabId: -1,
                responseHeaders: [{ name: "Content-Length", value: "1000" }],
            }),
            makeCompletedDetails({
                tabId: webTab.id,
                fromCache: true,
                responseHeaders: [{ name: "Content-Length", value: "1000" }],
            }),
            makeCompletedDetails({
                tabId: webTab.id,
                method: "HEAD",
                responseHeaders: [{ name: "Content-Length", value: "1000" }],
            }),
            makeCompletedDetails({
                tabId: webTab.id,
                url: "chrome-extension://abcdef/chunk.js",
                initiator: "https://example.com",
                responseHeaders: [{ name: "Content-Length", value: "1000" }],
            }),
            makeCompletedDetails({
                tabId: webTab.id,
                url: "moz-extension://1234-5678/popup.html",
                initiator: undefined,
                responseHeaders: [{ name: "Content-Length", value: "1000" }],
            }),
            makeCompletedDetails({
                tabId: chromeTab.id,
                type: "main_frame",
                url: "chrome-extension://abcdef/dashboard.html",
                initiator: undefined,
                responseHeaders: [{ name: "Content-Length", value: "41809" }],
            }),
            makeCompletedDetails({
                tabId: webTab.id,
                initiator: "chrome-extension://abcdef",
                responseHeaders: [{ name: "Content-Length", value: "1000" }],
            }),
            makeCompletedDetails({
                tabId: webTab.id,
                initiator: undefined,
                originUrl: "moz-extension://1234-5678/dashboard.html",
                responseHeaders: [{ name: "Content-Length", value: "1000" }],
            }),
            makeCompletedDetails({
                tabId: webTab.id,
                initiator: "https://example.com",
                documentUrl: "moz-extension://1234-5678/dashboard.html",
                responseHeaders: [{ name: "Content-Length", value: "1000" }],
            }),
            makeCompletedDetails({
                tabId: chromeTab.id,
                type: "image",
                url: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
                initiator: "https://i.ytimg.com",
                responseHeaders: [{ name: "Content-Length", value: "12345" }],
            }),
            makeCompletedDetails({
                tabId: firefoxTab.id,
                type: "image",
                url: "https://www.youtube.com/favicon.ico",
                initiator: undefined,
                responseHeaders: [{ name: "Content-Length", value: "4096" }],
            }),
            makeCompletedDetails({
                tabId: webTab.id,
                type: "main_frame",
                url: "https://files.example.com/archive.zip",
                responseHeaders: attachmentHeaders,
            }),
            makeCompletedDetails({
                tabId: webTab.id,
                type: "sub_frame",
                url: "https://files.example.com/archive.zip",
                responseHeaders: attachmentHeaders,
            }),
            makeCompletedDetails({
                tabId: webTab.id,
                type: "other",
                url: "https://files.example.com/archive.zip",
                responseHeaders: attachmentHeaders,
            }),
        ];

        for (const details of ignoredRequests) {
            fakeWebRequest.onCompleted.trigger(details);
        }

        await flushMacrotask();
        expect(tracker.hasPendingUsage).toBe(false);

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: webTab.id,
                type: "xmlhttprequest",
                url: "https://api.example.com/export",
                responseHeaders: [
                    { name: "Content-Disposition", value: 'attachment; filename="export.json"' },
                    { name: "Content-Length", value: "2500" },
                ],
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: webTab.id,
                type: "main_frame",
                url: "https://inline.example.com/doc",
                responseHeaders: [
                    { name: "Content-Disposition", value: "inline" },
                    { name: "Content-Length", value: "3500" },
                ],
            }),
        );

        await waitFor(() => {
            expect(tracker.hasPendingUsage).toBe(true);
        });
        await flushMacrotask();
        await tracker.flush();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://example.com")]: 2_500,
            [origin("https://inline.example.com")]: 3_500,
        });
        expect(await getAllWatchHistory()).toEqual([]);
        expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    test("returns quietly on closed tabs, empty non-main_frame tab URLs, and missing or invalid Content-Length headers", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        const tracker = createUsageTracker({ downloads: null });
        cleanups.push(tracker.start());

        const emptyTab = await fakeBrowser.tabs.create({ url: "" });
        const validTab = await fakeBrowser.tabs.create({ url: "https://example.com/page" });

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: 999_999,
                type: "script",
                url: "https://cdn.example.com/closed.js",
                responseHeaders: [{ name: "Content-Length", value: "4096" }],
            }),
        );

        const rejectedGetSpy = spyOn(chrome.tabs, "get").mockImplementationOnce(async () => {
            throw new Error("No tab with id: 888888.");
        });
        cleanups.push(() => rejectedGetSpy.mockRestore());
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: 888_888,
                type: "script",
                url: "https://cdn.example.com/rejected-closed.js",
                responseHeaders: [{ name: "Content-Length", value: "4096" }],
            }),
        );

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: emptyTab.id,
                type: "image",
                url: "https://cdn.example.com/banner.png",
                responseHeaders: [{ name: "Content-Length", value: "2048" }],
            }),
        );

        for (const headers of [
            undefined,
            [{ name: "Content-Length", value: "0" }],
            [{ name: "Content-Length", value: "-50" }],
            [{ name: "Content-Length", value: "not-a-number" }],
            [{ name: "Content-Length", value: "1e308" }],
        ]) {
            fakeWebRequest.onCompleted.trigger(
                makeCompletedDetails({
                    tabId: validTab.id,
                    type: "xmlhttprequest",
                    url: "https://cdn.example.com/invalid.bin",
                    responseHeaders: headers,
                }),
            );
        }

        await flushMacrotask();
        await tracker.flush();

        expect(tracker.hasPendingUsage).toBe(false);
        expect(await getAllSiteUsage()).toEqual([]);
        expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    test("attributes main_frame requests directly to details.url without querying stale or empty tab.url", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        await addVideoMetadata({
            type: "youtube",
            mediaId: "dQw4w9WgXcQ",
            title: "YT Video",
            channelName: "Channel",
            channelUrl: "https://www.youtube.com/@channel",
            thumbnailUrl: "",
        });

        const tabsGetSpy = spyOn(chrome.tabs, "get");
        cleanups.push(() => tabsGetSpy.mockRestore());

        const tracker = createUsageTracker({ downloads: null });
        cleanups.push(tracker.start());

        const emptyTab = await fakeBrowser.tabs.create({ url: "" });
        const previousOriginTab = await fakeBrowser.tabs.create({
            url: "https://previous.example/old",
        });

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: emptyTab.id,
                type: "main_frame",
                url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                responseHeaders: [{ name: "Content-Length", value: "12000" }],
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: previousOriginTab.id,
                type: "main_frame",
                url: "https://destination.example/article",
                responseHeaders: [{ name: "Content-Length", value: "8000" }],
            }),
        );

        await waitFor(() => {
            expect(tracker.hasPendingUsage).toBe(true);
        });
        await flushMacrotask();
        await tracker.flush();

        expect(tabsGetSpy).not.toHaveBeenCalled();
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://www.youtube.com")]: 12_000,
            [origin("https://destination.example")]: 8_000,
        });
        expect((await getAllWatchHistory())[0]?.videos).toEqual({
            [toVideoKey("youtube", "dQw4w9WgXcQ")]: 12_000,
        });
        expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    test("attributes watch history for YouTube, Twitch, and Kick media pages and skips non-media pages", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        const recordMetadata = jest.fn(async () => {});
        const tracker = createUsageTracker({ downloads: null, recordMetadata });
        cleanups.push(tracker.start());

        const tabs = await Promise.all([
            fakeBrowser.tabs.create({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }),
            fakeBrowser.tabs.create({ url: "https://www.twitch.tv/shroud" }),
            fakeBrowser.tabs.create({ url: "https://kick.com/xqc/videos/vod-123" }),
            fakeBrowser.tabs.create({ url: "https://www.youtube.com/embed/dQw4w9WgXcQ" }),
            fakeBrowser.tabs.create({ url: "https://www.twitch.tv/directory" }),
            fakeBrowser.tabs.create({ url: "https://kick.com/browse" }),
        ]);

        for (const tab of tabs) {
            fakeWebRequest.onCompleted.trigger(
                makeCompletedDetails({
                    tabId: tab.id,
                    url: "https://cdn.example.net/segment.ts",
                    initiator: "https://example.com",
                    responseHeaders: [{ name: "content-length", value: "1000" }],
                }),
            );
        }

        await waitFor(() => {
            expect(tracker.hasPendingUsage).toBe(true);
        });
        await flushMacrotask();
        await tracker.flush();

        expect((await getAllWatchHistory())[0]?.videos).toEqual({
            [toVideoKey("youtube", "dQw4w9WgXcQ")]: 1_000,
            [toVideoKey("twitch", "shroud")]: 1_000,
            [toVideoKey("kick", "vod-123")]: 1_000,
        });
        expect(recordMetadata).toHaveBeenCalledTimes(3);
        expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    test("skips tabs.get when paused and drops webRequest bytes for excluded sites", async () => {
        let policyState: TrackingPolicy = {
            trackingEnabled: false,
            excludedSites: [parseExcludedSite("excluded.example")!],
        };
        const trackingPolicy = {
            ensureLoaded: async () => policyState,
            evaluate: (urlOrOrigin: string) => evaluateTrackingPolicy(policyState, urlOrOrigin),
        };

        const tracker = createUsageTracker({ downloads: null, trackingPolicy });
        cleanups.push(tracker.start());

        const tab = await fakeBrowser.tabs.create({ url: "https://excluded.example/page" });
        const tabsGetSpy = spyOn(chrome.tabs, "get");
        cleanups.push(() => tabsGetSpy.mockRestore());

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: tab.id,
                type: "xmlhttprequest",
                url: "https://cdn.example.com/stream/master.m3u8",
                responseHeaders: [{ name: "Content-Length", value: "8000" }],
            }),
        );
        await flushMacrotask();

        expect(tabsGetSpy).not.toHaveBeenCalled();
        expect(tracker.hasPendingUsage).toBe(false);

        policyState = { ...policyState, trackingEnabled: true };
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: tab.id,
                type: "script",
                url: "https://cdn.excluded.example/app.js",
                responseHeaders: [{ name: "Content-Length", value: "12000" }],
            }),
        );
        await waitFor(() => {
            expect(tabsGetSpy).toHaveBeenCalledTimes(1);
        });
        await flushMacrotask();

        expect(tracker.hasPendingUsage).toBe(false);
        expect(await getAllSiteUsage()).toEqual([]);
    });
});
