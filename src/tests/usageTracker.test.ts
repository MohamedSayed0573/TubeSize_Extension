import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { toOrigin } from "@lib/domain";
import { toVideoKey } from "@lib/platformUrl";
import {
    evaluateTrackingPolicy,
    parseExcludedSite,
    type TrackingPolicy,
} from "@lib/trackingPolicy";
import { fakeBrowser } from "@webext-core/fake-browser";

import { addVideoMetadata, clearDatabaseData, getAllSiteUsage, getAllWatchHistory } from "@/db";
import { createDownloadDedup } from "@/entrypoints/background/downloadDedup";
import {
    createTabMediaRegistry,
    type TabMediaStorage,
} from "@/entrypoints/background/tabMediaRegistry";
import { createUsageIngestion } from "@/entrypoints/background/usageIngestion";
import {
    type CompletedRequestDetails,
    isCountableRequest,
    setupTrackUsage,
    trackRequest,
} from "@/entrypoints/background/usageTracker";

import { fakeWebRequest } from "./fakeWebRequest";

function origin(url: string) {
    const parsed = toOrigin(url);
    if (!parsed) throw new Error(`Invalid test origin: ${url}`);
    return parsed;
}

function makeDetails(overrides: Partial<CompletedRequestDetails> = {}): CompletedRequestDetails {
    return {
        documentLifecycle: "active",
        frameId: 0,
        frameType: "outermost_frame",
        method: "GET",
        parentFrameId: -1,
        requestId: "req-1",
        tabId: 1,
        timeStamp: 1_700_000_000_000,
        type: "script",
        url: "https://example.com/asset.js",
        fromCache: false,
        statusCode: 200,
        statusLine: "HTTP/1.1 200 OK",
        ...overrides,
    };
}

const cleanups: Array<() => void> = [];

afterEach(async () => {
    while (cleanups.length > 0) cleanups.pop()?.();
    fakeBrowser.reset();
    await clearDatabaseData();
});

describe("isCountableRequest", () => {
    test("accepts normal tab GET requests from web origins", () => {
        expect(
            isCountableRequest(
                makeDetails({
                    initiator: "https://example.com",
                }),
            ),
        ).toBe(true);
    });

    test("excludes background tabless requests, cached responses, and HEAD requests", () => {
        expect(isCountableRequest(makeDetails({ tabId: -1 }))).toBe(false);
        expect(isCountableRequest(makeDetails({ fromCache: true }))).toBe(false);
        expect(isCountableRequest(makeDetails({ method: "HEAD" }))).toBe(false);
    });

    test("excludes chrome-extension and moz-extension target URLs even when initiator is absent or web", () => {
        expect(
            isCountableRequest(
                makeDetails({
                    url: "chrome-extension://abcdef/dashboard.html",
                    initiator: undefined,
                }),
            ),
        ).toBe(false);
        expect(
            isCountableRequest(
                makeDetails({
                    url: "chrome-extension://abcdef/chunk.js",
                    initiator: "https://example.com",
                }),
            ),
        ).toBe(false);
        expect(
            isCountableRequest(
                makeDetails({
                    url: "moz-extension://1234-5678/popup.html",
                    initiator: undefined,
                }),
            ),
        ).toBe(false);
    });

    test("excludes requests whose initiator, originUrl, or documentUrl is an extension URL", () => {
        expect(
            isCountableRequest(
                makeDetails({
                    initiator: "chrome-extension://abcdef",
                }),
            ),
        ).toBe(false);
        expect(
            isCountableRequest(
                makeDetails({
                    initiator: undefined,
                    originUrl: "moz-extension://1234-5678/dashboard.html",
                }),
            ),
        ).toBe(false);
        expect(
            isCountableRequest(
                makeDetails({
                    initiator: "https://example.com",
                    documentUrl: "moz-extension://1234-5678/dashboard.html",
                }),
            ),
        ).toBe(false);
    });
});

describe("trackRequest", () => {
    test("skips extension page navigations without recording usage or logging errors", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());
        const ingestion = createUsageIngestion();
        const tab = await fakeBrowser.tabs.create({
            url: "chrome-extension://abcdef/dashboard.html#/daily",
        });

        await trackRequest(
            ingestion,
            makeDetails({
                tabId: tab.id,
                type: "main_frame",
                url: "chrome-extension://abcdef/dashboard.html",
                initiator: undefined,
                responseHeaders: [{ name: "Content-Length", value: "41809" }],
            }),
        );
        await ingestion.flush();

        expect(ingestion.hasPendingUsage).toBe(false);
        expect(await getAllSiteUsage()).toEqual([]);
        expect(await getAllWatchHistory()).toEqual([]);
        expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    test("skips third-party subresources loaded inside chrome-extension and moz-extension tabs", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());
        const ingestion = createUsageIngestion();
        const chromeTab = await fakeBrowser.tabs.create({
            url: "chrome-extension://abcdef/dashboard.html#/platform/youtube",
        });
        const firefoxTab = await fakeBrowser.tabs.create({
            url: "moz-extension://1234-5678/popup.html#/",
        });

        await trackRequest(
            ingestion,
            makeDetails({
                tabId: chromeTab.id,
                type: "image",
                url: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
                initiator: "https://i.ytimg.com",
                responseHeaders: [{ name: "Content-Length", value: "12345" }],
            }),
        );
        await trackRequest(
            ingestion,
            makeDetails({
                tabId: firefoxTab.id,
                type: "image",
                url: "https://www.youtube.com/favicon.ico",
                initiator: undefined,
                responseHeaders: [{ name: "Content-Length", value: "4096" }],
            }),
        );
        await ingestion.flush();

        expect(ingestion.hasPendingUsage).toBe(false);
        expect(await getAllSiteUsage()).toEqual([]);
        expect(await getAllWatchHistory()).toEqual([]);
        expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    test("buffers Content-Length bytes under the tab origin and persists on flush", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());
        const ingestion = createUsageIngestion();
        const tab = await fakeBrowser.tabs.create({
            url: "https://example.com/article",
        });

        await trackRequest(
            ingestion,
            makeDetails({
                tabId: tab.id,
                url: "https://cdn.example.net/app.js",
                initiator: "https://example.com",
                responseHeaders: [{ name: "content-length", value: "25000" }],
            }),
        );

        expect(ingestion.hasPendingUsage).toBe(true);
        await ingestion.flush();

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://example.com")]: 25_000,
        });
        expect(await getAllWatchHistory()).toEqual([]);
        expect(await fakeBrowser.action.getBadgeText({})).toBe("25K");
        expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    test("attributes watch history for YouTube, Twitch, and Kick media pages and skips non-media pages", async () => {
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
        await addVideoMetadata({
            type: "twitch",
            contentType: "live",
            mediaId: "shroud",
            url: "https://www.twitch.tv/shroud",
            title: "Shroud",
            channelName: "shroud",
            channelUrl: "https://www.twitch.tv/shroud",
            thumbnailUrl: "",
        });
        await addVideoMetadata({
            type: "kick",
            contentType: "vod",
            mediaId: "vod-123",
            url: "https://kick.com/xqc/videos/vod-123",
            title: "xQc VOD",
            channelName: "xqc",
            channelUrl: "https://kick.com/xqc",
            thumbnailUrl: "",
        });

        const ingestion = createUsageIngestion();
        const tabs = await Promise.all([
            fakeBrowser.tabs.create({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }),
            fakeBrowser.tabs.create({ url: "https://www.twitch.tv/shroud" }),
            fakeBrowser.tabs.create({ url: "https://kick.com/xqc/videos/vod-123" }),
            fakeBrowser.tabs.create({ url: "https://www.youtube.com/embed/dQw4w9WgXcQ" }),
            fakeBrowser.tabs.create({ url: "https://www.twitch.tv/directory" }),
            fakeBrowser.tabs.create({ url: "https://kick.com/browse" }),
        ]);

        for (const tab of tabs) {
            await trackRequest(
                ingestion,
                makeDetails({
                    tabId: tab.id,
                    url: "https://cdn.example.net/segment.ts",
                    initiator: "https://example.com",
                    responseHeaders: [{ name: "content-length", value: "1000" }],
                }),
            );
        }

        await ingestion.flush();

        expect((await getAllWatchHistory())[0]?.videos).toEqual({
            [toVideoKey("youtube", "dQw4w9WgXcQ")]: 1000,
            [toVideoKey("twitch", "shroud")]: 1000,
            [toVideoKey("kick", "vod-123")]: 1000,
        });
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

        const ingestion = createUsageIngestion();
        const emptyTab = await fakeBrowser.tabs.create({ url: "" });
        const previousOriginTab = await fakeBrowser.tabs.create({
            url: "https://previous.example/old",
        });

        await trackRequest(
            ingestion,
            makeDetails({
                tabId: emptyTab.id,
                type: "main_frame",
                url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                responseHeaders: [{ name: "Content-Length", value: "12000" }],
            }),
        );
        await trackRequest(
            ingestion,
            makeDetails({
                tabId: previousOriginTab.id,
                type: "main_frame",
                url: "https://destination.example/article",
                responseHeaders: [{ name: "Content-Length", value: "8000" }],
            }),
        );
        await ingestion.flush();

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

    test("returns quietly on closed tabs, empty non-main_frame tab URLs, and out-of-range Content-Length headers", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        const ingestion = createUsageIngestion();
        const emptyTab = await fakeBrowser.tabs.create({ url: "" });
        const validTab = await fakeBrowser.tabs.create({ url: "https://example.com/page" });

        await trackRequest(
            ingestion,
            makeDetails({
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
        await trackRequest(
            ingestion,
            makeDetails({
                tabId: 888_888,
                type: "script",
                url: "https://cdn.example.com/rejected-closed.js",
                responseHeaders: [{ name: "Content-Length", value: "4096" }],
            }),
        );
        await trackRequest(
            ingestion,
            makeDetails({
                tabId: emptyTab.id,
                type: "image",
                url: "https://cdn.example.com/banner.png",
                responseHeaders: [{ name: "Content-Length", value: "2048" }],
            }),
        );
        await trackRequest(
            ingestion,
            makeDetails({
                tabId: validTab.id,
                type: "xmlhttprequest",
                url: "https://cdn.example.com/overflow.bin",
                responseHeaders: [{ name: "Content-Length", value: "1e308" }],
            }),
        );
        await ingestion.flush();

        expect(ingestion.hasPendingUsage).toBe(false);
        expect(await getAllSiteUsage()).toEqual([]);
        expect(consoleErrorSpy).not.toHaveBeenCalled();
    });
});

describe("setupTrackUsage", () => {
    test("flushes pending buffered usage immediately when a tab closes", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        const ingestion = createUsageIngestion();
        const teardown = setupTrackUsage(ingestion);
        cleanups.push(teardown);

        expect(fakeWebRequest.onCompleted.hasListeners()).toBe(true);
        expect(fakeWebRequest.onCompleted.getRegistrations()).toEqual([
            {
                filter: { urls: ["<all_urls>"] },
                extraInfoSpec: ["responseHeaders", "extraHeaders"],
            },
        ]);

        const tab = await fakeBrowser.tabs.create({ url: "https://example.com/closing" });
        fakeWebRequest.onCompleted.trigger(
            makeDetails({
                tabId: tab.id,
                url: "https://cdn.example.net/bundle.js",
                initiator: "https://example.com",
                responseHeaders: [{ name: "Content-Length", value: "15000" }],
            }),
        );
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(ingestion.hasPendingUsage).toBe(true);

        await fakeBrowser.tabs.onRemoved.trigger(tab.id!, {
            windowId: tab.windowId ?? 1,
            isWindowClosing: false,
        });
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(ingestion.hasPendingUsage).toBe(false);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://example.com")]: 15_000,
        });
        expect(await fakeBrowser.action.getBadgeText({})).toBe("15K");
        expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    test("skips flush on tab close when nothing is buffered and logs flush failures", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        const writeSiteUsage = spyOn({ write: async () => {} }, "write").mockRejectedValue(
            new Error("idb unavailable"),
        );
        const ingestion = createUsageIngestion({
            writeSiteUsage,
        });
        const teardown = setupTrackUsage(ingestion);
        cleanups.push(teardown);

        await fakeBrowser.tabs.onRemoved.trigger(1, {
            windowId: 1,
            isWindowClosing: false,
        });
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(writeSiteUsage).not.toHaveBeenCalled();

        ingestion.bufferTabUsage("https://example.com/page", 4_000);
        await fakeBrowser.tabs.onRemoved.trigger(1, {
            windowId: 1,
            isWindowClosing: false,
        });
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(writeSiteUsage).toHaveBeenCalledTimes(1);
        expect(consoleErrorSpy).toHaveBeenCalledWith(
            "Failed to flush usage on tab close:",
            expect.any(Error),
        );

        teardown();
        expect(fakeWebRequest.onCompleted.hasListeners()).toBe(false);
        await fakeBrowser.tabs.onRemoved.trigger(2, {
            windowId: 1,
            isWindowClosing: false,
        });
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(writeSiteUsage).toHaveBeenCalledTimes(1);
    });

    test("clears tabMediaRegistry on main_frame navigation and attributes embedded sub_frame bytes to watchHistory", async () => {
        await addVideoMetadata({
            type: "youtube",
            mediaId: "bHQqvYy5KYo",
            title: "Google I/O 2011",
            channelName: "Google Developers",
            channelUrl: "https://www.youtube.com/@googledevelopers",
            thumbnailUrl: "",
        });

        const ingestion = createUsageIngestion();
        const registry = createTabMediaRegistry({ storage: null });
        const teardown = setupTrackUsage(ingestion, undefined, registry);
        cleanups.push(teardown);

        expect(fakeWebRequest.onBeforeRequest.getRegistrations()).toEqual([
            {
                filter: {
                    urls: ["<all_urls>"],
                    types: ["main_frame", "sub_frame"],
                },
            },
        ]);

        const tab = await fakeBrowser.tabs.create({
            url: "https://developers.google.com/youtube/iframe_api_reference",
        });
        const tabId = tab.id!;

        fakeWebRequest.onBeforeRequest.trigger(
            makeDetails({
                tabId,
                frameId: 7,
                type: "sub_frame",
                url: "https://www.youtube.com/embed/bHQqvYy5KYo?enablejsapi=1",
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeDetails({
                tabId,
                frameId: 0,
                type: "xmlhttprequest",
                url: "https://cdn.example.com/lesson-1/master.m3u8",
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeDetails({
                tabId,
                frameId: 7,
                type: "xmlhttprequest",
                url: "https://rr1---sn-example.googlevideo.com/videoplayback?id=1",
                initiator: "https://www.youtube.com",
                responseHeaders: [{ name: "Content-Length", value: "250000" }],
            }),
        );
        await new Promise((resolve) => setTimeout(resolve, 20));
        await ingestion.flush();

        expect(await registry.getTabMedia(tabId)).toHaveLength(1);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://developers.google.com")]: 250_000,
        });
        expect((await getAllWatchHistory())[0]?.videos).toEqual({
            [toVideoKey("youtube", "bHQqvYy5KYo")]: 250_000,
        });

        fakeWebRequest.onBeforeRequest.trigger(
            makeDetails({
                tabId,
                type: "main_frame",
                url: "https://developers.google.com/next",
            }),
        );
        expect(await registry.getTabMedia(tabId)).toEqual([]);

        teardown();
        expect(fakeWebRequest.onBeforeRequest.hasListeners()).toBe(false);
        expect(fakeWebRequest.onCompleted.hasListeners()).toBe(false);
    });

    test("clears tabMediaRegistry on SPA URL changes while preserving manifests across initial commit and hash jumps", async () => {
        const ingestion = createUsageIngestion();
        const registry = createTabMediaRegistry({ storage: null });
        cleanups.push(setupTrackUsage(ingestion, undefined, registry));

        const tab = await fakeBrowser.tabs.create({ url: "https://www.twitch.tv/shroud" });
        const tabId = tab.id!;

        fakeWebRequest.onBeforeRequest.trigger(
            makeDetails({
                tabId,
                type: "main_frame",
                url: "https://www.twitch.tv/shroud",
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeDetails({
                tabId,
                frameId: 0,
                type: "xmlhttprequest",
                url: "https://usher.ttvnw.net/api/channel/hls/shroud.m3u8",
            }),
        );

        // Initial URL commit matching main_frame keeps manifests intact.
        await fakeBrowser.tabs.onUpdated.trigger(
            tabId,
            { url: "https://www.twitch.tv/shroud" },
            tab,
        );
        expect(await registry.getTabMedia(tabId)).toHaveLength(1);

        // Hash-only navigation keeps manifests intact.
        await fakeBrowser.tabs.onUpdated.trigger(
            tabId,
            { url: "https://www.twitch.tv/shroud#chat" },
            tab,
        );
        expect(await registry.getTabMedia(tabId)).toHaveLength(1);

        // SPA navigation to a different path clears stale manifests.
        await fakeBrowser.tabs.onUpdated.trigger(
            tabId,
            { url: "https://www.twitch.tv/directory" },
            tab,
        );
        expect(await registry.getTabMedia(tabId)).toEqual([]);
    });

    test("clears hydrated tabMediaRegistry entries on the first SPA URL change after a worker restart", async () => {
        let persisted: Awaited<ReturnType<TabMediaStorage["get"]>> = null;
        const storage: TabMediaStorage = {
            get: async () => persisted,
            set: async (value) => {
                persisted = value;
            },
        };

        const tab = await fakeBrowser.tabs.create({ url: "https://www.twitch.tv/shroud" });
        const tabId = tab.id!;

        // Worker instance 1 observes a stream manifest and persists it to session storage.
        const registry1 = createTabMediaRegistry({ storage });
        const teardown1 = setupTrackUsage(createUsageIngestion(), undefined, registry1);
        fakeWebRequest.onBeforeRequest.trigger(
            makeDetails({
                tabId,
                type: "main_frame",
                url: "https://www.twitch.tv/shroud",
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeDetails({
                tabId,
                frameId: 0,
                type: "xmlhttprequest",
                url: "https://usher.ttvnw.net/api/channel/hls/shroud.m3u8",
            }),
        );
        expect(await registry1.getTabMedia(tabId)).toHaveLength(1);
        teardown1();

        // Worker instance 2 starts with an empty in-memory lastTabUrl map and hydrated storage.
        const registry2 = createTabMediaRegistry({ storage });
        cleanups.push(setupTrackUsage(createUsageIngestion(), undefined, registry2));

        // First SPA navigation after restart clears the persisted stream manifest.
        await fakeBrowser.tabs.onUpdated.trigger(
            tabId,
            { url: "https://www.twitch.tv/directory" },
            tab,
        );
        expect(await registry2.getTabMedia(tabId)).toEqual([]);
    });

    test("skips tabs.get when paused while keeping tabMediaRegistry active, and skips dedup/buffering for excluded sites", async () => {
        let policyState: TrackingPolicy = {
            trackingEnabled: false,
            excludeLocalAddresses: true,
            excludedSites: [parseExcludedSite("excluded.example")!],
        };
        const trackingPolicy = {
            ensureLoaded: async () => policyState,
            evaluate: (urlOrOrigin: string) => evaluateTrackingPolicy(policyState, urlOrOrigin),
        };

        const ingestion = createUsageIngestion({ trackingPolicy });
        const registry = createTabMediaRegistry({ storage: null });
        const dedup = createDownloadDedup((tabUrl, bytes) => {
            ingestion.bufferTabUsage(tabUrl, bytes);
        });
        dedup.setActive(true);
        cleanups.push(() => dedup.dispose());

        const interceptSpy = spyOn(dedup, "interceptWebRequest");
        cleanups.push(() => interceptSpy.mockRestore());

        const teardown = setupTrackUsage(ingestion, dedup, registry, trackingPolicy);
        cleanups.push(teardown);

        const tab = await fakeBrowser.tabs.create({ url: "https://excluded.example/page" });
        const tabsGetSpy = spyOn(chrome.tabs, "get");
        cleanups.push(() => tabsGetSpy.mockRestore());

        fakeWebRequest.onCompleted.trigger(
            makeDetails({
                tabId: tab.id,
                type: "xmlhttprequest",
                url: "https://cdn.example.com/stream/master.m3u8",
                responseHeaders: [{ name: "Content-Length", value: "8000" }],
            }),
        );
        await new Promise((resolve) => setTimeout(resolve, 15));

        expect(await registry.getTabMedia(tab.id!)).toHaveLength(1);
        expect(tabsGetSpy).not.toHaveBeenCalled();
        expect(ingestion.hasPendingUsage).toBe(false);

        policyState = { ...policyState, trackingEnabled: true };
        await trackRequest(
            ingestion,
            makeDetails({
                tabId: tab.id,
                type: "script",
                url: "https://cdn.excluded.example/app.js",
                responseHeaders: [{ name: "Content-Length", value: "12000" }],
            }),
            dedup,
            registry,
            trackingPolicy,
        );

        expect(tabsGetSpy).toHaveBeenCalledTimes(1);
        expect(interceptSpy).not.toHaveBeenCalled();
        expect(ingestion.hasPendingUsage).toBe(false);
        expect(await getAllSiteUsage()).toEqual([]);
    });
});
