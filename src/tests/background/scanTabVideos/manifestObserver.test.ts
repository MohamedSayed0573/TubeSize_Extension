import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { fakeBrowser } from "@webext-core/fake-browser";

import { createPageVideoDetector } from "@/entrypoints/background/pageVideos";
import { createManifestObserver } from "@/entrypoints/background/pageVideos/manifestObserver";

import { fakeWebRequest, installFakeWebRequest } from "../../fakeWebRequest";
import { createMemoryStorage, makeRequest } from "./helpers";

const cleanups: Array<() => void> = [];

function makeBeforeRequestDetails(
    overrides: Partial<chrome.webRequest.OnBeforeRequestDetails> = {},
): chrome.webRequest.OnBeforeRequestDetails {
    return {
        documentLifecycle: "active",
        frameId: 0,
        frameType: "outermost_frame",
        method: "GET",
        parentFrameId: -1,
        requestId: "req-1",
        tabId: 1,
        timeStamp: 1_700_000_000_000,
        type: "main_frame",
        url: "https://example.com/page",
        ...overrides,
    };
}

function makeCompletedDetails(
    overrides: Partial<chrome.webRequest.OnCompletedDetails> = {},
): chrome.webRequest.OnCompletedDetails {
    return {
        documentLifecycle: "active",
        frameId: 0,
        frameType: "outermost_frame",
        method: "GET",
        parentFrameId: -1,
        requestId: "req-1",
        tabId: 1,
        timeStamp: 1_700_000_000_000,
        type: "xmlhttprequest",
        url: "https://cdn.example.com/master.m3u8",
        fromCache: false,
        statusCode: 200,
        statusLine: "HTTP/1.1 200 OK",
        responseHeaders: [],
        ...overrides,
    };
}

beforeEach(() => {
    fakeBrowser.reset();
    installFakeWebRequest();
});

afterEach(() => {
    while (cleanups.length > 0) {
        cleanups.pop()?.();
    }
});

describe("createManifestObserver", () => {
    test("observes HLS and DASH manifests while ignoring direct video, errors, extension URLs, and tabless requests", async () => {
        const registry = createManifestObserver({ storage: null });

        registry.observeRequest(makeRequest({ url: "https://cdn.example.com/live/master.m3u8" }));
        registry.observeRequest(
            makeRequest({
                url: "https://cdn.example.com/stream/playlist",
                responseHeaders: [
                    { name: "Content-Type", value: "application/vnd.apple.mpegurl; charset=utf-8" },
                ],
            }),
        );
        registry.observeRequest(makeRequest({ url: "https://cdn.example.com/dash/manifest.mpd" }));

        registry.observeRequest(
            makeRequest({
                type: "media",
                url: "https://cdn.example.com/video/clip.mp4",
                responseHeaders: [{ name: "Content-Type", value: "video/mp4" }],
            }),
        );
        registry.observeRequest(
            makeRequest({ url: "https://cdn.example.com/fail.m3u8", statusCode: 404 }),
        );
        registry.observeRequest(
            makeRequest({ url: "chrome-extension://extension-id/player/master.m3u8" }),
        );
        registry.observeRequest(
            makeRequest({ url: "moz-extension://extension-id/player/manifest.mpd" }),
        );
        registry.observeRequest(makeRequest({ tabId: -1 }));

        expect(await registry.getManifests(1)).toMatchObject([
            { kind: "hls", url: "https://cdn.example.com/live/master.m3u8", frameId: 0 },
            { kind: "hls", url: "https://cdn.example.com/stream/playlist", frameId: 0 },
            { kind: "dash", url: "https://cdn.example.com/dash/manifest.mpd", frameId: 0 },
        ]);
    });

    test("deduplicates URLs, enforces per-tab bounds, and clears on clearTab", async () => {
        const registry = createManifestObserver({
            maxEntriesPerTab: 2,
            storage: null,
        });

        registry.observeRequest(makeRequest({ tabId: 1, url: "https://cdn.example.com/a.m3u8" }));
        registry.observeRequest(makeRequest({ tabId: 1, url: "https://cdn.example.com/b.m3u8" }));
        registry.observeRequest(makeRequest({ tabId: 1, url: "https://cdn.example.com/a.m3u8" }));
        registry.observeRequest(makeRequest({ tabId: 1, url: "https://cdn.example.com/c.m3u8" }));

        expect((await registry.getManifests(1)).map((entry) => entry.url)).toEqual([
            "https://cdn.example.com/a.m3u8",
            "https://cdn.example.com/c.m3u8",
        ]);

        registry.clearTab(1);
        expect(await registry.getManifests(1)).toEqual([]);
    });

    test("persists observations across worker restarts and honors pre-hydration clearTab", async () => {
        const storage = createMemoryStorage();

        const firstWorker = createManifestObserver({ storage });
        firstWorker.observeRequest(
            makeRequest({ tabId: 7, url: "https://cdn.example.com/a/master.m3u8" }),
        );
        firstWorker.observeRequest(
            makeRequest({ tabId: 8, url: "https://cdn.example.com/b/master.m3u8" }),
        );
        await firstWorker.getManifests(7);

        const secondWorker = createManifestObserver({ storage });
        expect(await secondWorker.getManifests(7)).toMatchObject([
            { kind: "hls", url: "https://cdn.example.com/a/master.m3u8", frameId: 0 },
        ]);

        const thirdWorker = createManifestObserver({ storage });
        thirdWorker.clearTab(7);
        expect(await thirdWorker.getManifests(7)).toEqual([]);
        expect(await thirdWorker.getManifests(8)).toHaveLength(1);
    });

    test("start() registers filtered webRequest + tabs listeners, handles frame/tab clears, and detaches on teardown", async () => {
        const registry = createManifestObserver({ storage: null });
        const stop = registry.start();
        cleanups.push(stop);

        expect(registry.start()).toBe(stop);

        expect(fakeWebRequest.onBeforeRequest.getRegistrations()).toEqual([
            {
                filter: { urls: ["<all_urls>"], types: ["main_frame", "sub_frame"] },
            },
        ]);
        expect(fakeWebRequest.onCompleted.getRegistrations()).toEqual([
            {
                filter: { urls: ["<all_urls>"], types: ["xmlhttprequest", "media", "other"] },
                extraInfoSpec: ["responseHeaders"],
            },
        ]);
        expect(fakeBrowser.tabs.onUpdated.hasListeners()).toBe(true);
        expect(fakeBrowser.tabs.onRemoved.hasListeners()).toBe(true);

        const tab = await fakeBrowser.tabs.create({ url: "https://example.com/watch" });
        const tabId = tab.id!;

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId,
                frameId: 0,
                type: "xmlhttprequest",
                url: "https://cdn.example.com/main/master.m3u8",
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId,
                frameId: 5,
                type: "media",
                url: "https://cdn.example.com/sub5/stream.mpd",
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId,
                frameId: 6,
                type: "other",
                url: "https://cdn.example.com/sub6/playlist",
                responseHeaders: [{ name: "Content-Type", value: "application/vnd.apple.mpegurl" }],
            }),
        );

        expect((await registry.getManifests(tabId)).map((entry) => entry.url)).toEqual([
            "https://cdn.example.com/main/master.m3u8",
            "https://cdn.example.com/sub5/stream.mpd",
            "https://cdn.example.com/sub6/playlist",
        ]);

        fakeWebRequest.onBeforeRequest.trigger(
            makeBeforeRequestDetails({
                tabId,
                frameId: 5,
                type: "sub_frame",
                url: "chrome-extension://extension-id/embed.html",
            }),
        );
        expect(await registry.getManifests(tabId)).toHaveLength(3);

        fakeWebRequest.onBeforeRequest.trigger(
            makeBeforeRequestDetails({
                tabId,
                frameId: 5,
                type: "sub_frame",
                url: "https://player.example.com/next",
            }),
        );
        expect((await registry.getManifests(tabId)).map((entry) => entry.url)).toEqual([
            "https://cdn.example.com/main/master.m3u8",
            "https://cdn.example.com/sub6/playlist",
        ]);

        fakeWebRequest.onBeforeRequest.trigger(
            makeBeforeRequestDetails({
                tabId,
                frameId: 0,
                type: "main_frame",
                url: "https://example.com/other",
            }),
        );
        expect(await registry.getManifests(tabId)).toEqual([]);

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId,
                frameId: 0,
                url: "https://cdn.example.com/repopulated/master.m3u8",
            }),
        );
        expect(await registry.getManifests(tabId)).toHaveLength(1);
        await fakeBrowser.tabs.onRemoved.trigger(tabId, {
            windowId: tab.windowId ?? 1,
            isWindowClosing: false,
        });
        expect(await registry.getManifests(tabId)).toEqual([]);

        stop();
        stop();
        expect(fakeWebRequest.onBeforeRequest.hasListeners()).toBe(false);
        expect(fakeWebRequest.onCompleted.hasListeners()).toBe(false);
        expect(fakeBrowser.tabs.onUpdated.hasListeners()).toBe(false);
        expect(fakeBrowser.tabs.onRemoved.hasListeners()).toBe(false);

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId,
                frameId: 0,
                url: "https://cdn.example.com/after-stop/master.m3u8",
            }),
        );
        expect(await registry.getManifests(tabId)).toEqual([]);
    });

    test("start() clears manifests on SPA URL changes while preserving them across initial commit and hash jumps", async () => {
        const registry = createManifestObserver({ storage: null });
        cleanups.push(registry.start());

        const tab = await fakeBrowser.tabs.create({ url: "https://www.twitch.tv/shroud" });
        const tabId = tab.id!;

        fakeWebRequest.onBeforeRequest.trigger(
            makeBeforeRequestDetails({
                tabId,
                type: "main_frame",
                url: "https://www.twitch.tv/shroud",
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId,
                frameId: 0,
                type: "xmlhttprequest",
                url: "https://usher.ttvnw.net/api/channel/hls/shroud.m3u8",
            }),
        );

        await fakeBrowser.tabs.onUpdated.trigger(tabId, { status: "complete" }, tab);
        expect(await registry.getManifests(tabId)).toHaveLength(1);

        await fakeBrowser.tabs.onUpdated.trigger(
            tabId,
            { url: "https://www.twitch.tv/shroud" },
            tab,
        );
        expect(await registry.getManifests(tabId)).toHaveLength(1);

        await fakeBrowser.tabs.onUpdated.trigger(
            tabId,
            { url: "https://www.twitch.tv/shroud#chat" },
            tab,
        );
        expect(await registry.getManifests(tabId)).toHaveLength(1);

        await fakeBrowser.tabs.onUpdated.trigger(
            tabId,
            { url: "https://www.twitch.tv/directory" },
            tab,
        );
        expect(await registry.getManifests(tabId)).toEqual([]);
    });

    test("start() clears hydrated manifests on the first SPA URL change after a worker restart", async () => {
        const storage = createMemoryStorage();

        const tab = await fakeBrowser.tabs.create({ url: "https://www.twitch.tv/shroud" });
        const tabId = tab.id!;

        const registry1 = createManifestObserver({ storage });
        const stop1 = registry1.start();
        fakeWebRequest.onBeforeRequest.trigger(
            makeBeforeRequestDetails({
                tabId,
                type: "main_frame",
                url: "https://www.twitch.tv/shroud",
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId,
                frameId: 0,
                type: "xmlhttprequest",
                url: "https://usher.ttvnw.net/api/channel/hls/shroud.m3u8",
            }),
        );
        expect(await registry1.getManifests(tabId)).toHaveLength(1);
        stop1();

        const registry2 = createManifestObserver({ storage });
        cleanups.push(registry2.start());

        await fakeBrowser.tabs.onUpdated.trigger(
            tabId,
            { url: "https://www.twitch.tv/directory" },
            tab,
        );
        expect(await registry2.getManifests(tabId)).toEqual([]);
    });

    test("createPageVideoDetector starts manifest observation and scans tabs via pageVideos boundary", async () => {
        const detector = createPageVideoDetector({ storage: null });
        const stop = detector.start();
        cleanups.push(stop);

        const tab = await fakeBrowser.tabs.create({ url: "https://example.com/watch" });
        const tabId = tab.id!;

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId,
                frameId: 0,
                type: "xmlhttprequest",
                url: "https://cdn.example.com/live/master.m3u8",
            }),
        );

        const originalScripting = chrome.scripting;
        Object.defineProperty(chrome, "scripting", {
            configurable: true,
            value: {
                executeScript: async () => [
                    {
                        frameId: 0,
                        result: {
                            frameUrl: "https://example.com/watch",
                            pageTitle: "Detected Stream",
                            iframes: [],
                            videos: [
                                {
                                    currentSrc: "blob:https://example.com/stream",
                                    sources: [],
                                    isPlaying: true,
                                },
                            ],
                        },
                    },
                ],
            },
        });
        cleanups.push(() => {
            Object.defineProperty(chrome, "scripting", {
                configurable: true,
                value: originalScripting,
            });
        });

        expect(await detector.scanTab(tabId)).toMatchObject([
            {
                title: "Detected Stream",
                isPlaying: true,
                source: { kind: "hls", url: "https://cdn.example.com/live/master.m3u8" },
            },
        ]);

        stop();
        expect(fakeWebRequest.onCompleted.hasListeners()).toBe(false);
    });
});
