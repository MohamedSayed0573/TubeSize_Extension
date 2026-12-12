import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { fakeBrowser } from "@webext-core/fake-browser";

import { createPageVideoDiscovery } from "@/entrypoints/background/pageVideos";
import { createManifestObserver } from "@/entrypoints/background/pageVideos/manifestObserver";

import { fakeWebRequest, installFakeWebRequest } from "../../fakeWebRequest";
import {
    makeBeforeRequestDetails,
    makeCompletedDetails,
    stubScriptingExecuteScript,
} from "./helpers";

const cleanups: Array<() => void> = [];

beforeEach(() => {
    fakeBrowser.reset();
    installFakeWebRequest();
});

afterEach(() => {
    while (cleanups.length > 0) {
        cleanups.pop()?.();
    }
});

describe("createPageVideoDiscovery", () => {
    test("observes HLS and DASH manifests while ignoring errors, extension URLs, tabless requests, and progressive media without a player", async () => {
        const discovery = createPageVideoDiscovery();
        cleanups.push(discovery.start());

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({ url: "https://cdn.example.com/live/master.m3u8" }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                url: "https://cdn.example.com/stream/playlist",
                responseHeaders: [
                    { name: "Content-Type", value: "application/vnd.apple.mpegurl; charset=utf-8" },
                ],
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({ url: "https://cdn.example.com/dash/manifest.mpd" }),
        );

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                type: "media",
                url: "https://cdn.example.com/video/clip.mp4",
                responseHeaders: [{ name: "Content-Type", value: "video/mp4" }],
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({ url: "https://cdn.example.com/fail.m3u8", statusCode: 404 }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({ url: "chrome-extension://extension-id/player/master.m3u8" }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({ url: "moz-extension://extension-id/player/manifest.mpd" }),
        );
        fakeWebRequest.onCompleted.trigger(makeCompletedDetails({ tabId: -1 }));

        expect((await discovery.scanTab(1)).videos).toMatchObject([
            { source: { kind: "hls", url: "https://cdn.example.com/live/master.m3u8" } },
            { source: { kind: "hls", url: "https://cdn.example.com/stream/playlist" } },
            { source: { kind: "dash", url: "https://cdn.example.com/dash/manifest.mpd" } },
        ]);
    });

    test("coalesces progressive media byte ranges by path and records response volume", async () => {
        const observer = createManifestObserver();
        cleanups.push(observer.start());

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                type: "media",
                url: "https://video.example.com/track/video.mp4?bytestart=0&byteend=99",
                responseHeaders: [
                    { name: "Content-Type", value: "video/mp4" },
                    { name: "Content-Length", value: "100" },
                ],
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                type: "media",
                url: "https://video.example.com/track/video.mp4?bytestart=100&byteend=399",
                responseHeaders: [
                    { name: "Content-Type", value: "video/mp4" },
                    { name: "Content-Length", value: "300" },
                ],
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                type: "xmlhttprequest",
                url: "https://video.example.com/track/audio.mp4",
                responseHeaders: [
                    { name: "Content-Type", value: "audio/mp4" },
                    { name: "Content-Length", value: "75" },
                ],
            }),
        );
        const efg = encodeURIComponent(
            btoa(
                JSON.stringify({
                    vencode_tag: "dash_heaac_vbr3_audio",
                    video_id: 42,
                    duration_s: 1051,
                }),
            ),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                type: "media",
                url: `https://video.example.com/track/meta-audio.mp4?efg=${efg}&bytestart=0`,
                responseHeaders: [
                    { name: "Content-Type", value: "video/mp4" },
                    { name: "Content-Length", value: "50" },
                ],
            }),
        );
        // Adaptive-streaming segments belong to a manifest, not to progressive tracks.
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                type: "media",
                url: "https://video.example.com/track/segment.m4s",
                responseHeaders: [{ name: "Content-Type", value: "video/iso.segment" }],
            }),
        );

        expect(await observer.getManifests(1)).toMatchObject([
            {
                kind: "progressive",
                url: "https://video.example.com/track/video.mp4?bytestart=100&byteend=399",
                hits: 2,
                streamedBytes: 400,
            },
            {
                kind: "progressive",
                url: "https://video.example.com/track/audio.mp4",
                track: "audio",
                hits: 1,
                streamedBytes: 75,
            },
            {
                kind: "progressive",
                track: "audio",
                mediaGroup: "42",
                durationSeconds: 1051,
                hits: 1,
                streamedBytes: 50,
            },
        ]);
    });

    test("deduplicates URLs, enforces per-tab bounds, and clears on main-frame navigation", async () => {
        const discovery = createPageVideoDiscovery();
        cleanups.push(discovery.start());

        for (let i = 0; i < 40; i++) {
            fakeWebRequest.onCompleted.trigger(
                makeCompletedDetails({
                    tabId: 1,
                    url: `https://cdn.example.com/s${i}/master.m3u8`,
                }),
            );
        }
        // Re-observing s0 refreshes its recency so s1 becomes the oldest entry evicted by s40.
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({ tabId: 1, url: "https://cdn.example.com/s0/master.m3u8" }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({ tabId: 1, url: "https://cdn.example.com/s40/master.m3u8" }),
        );

        const urls = (await discovery.scanTab(1)).videos.map((video) => video.source.url);
        expect(urls).toHaveLength(40);
        expect(urls).toContain("https://cdn.example.com/s0/master.m3u8");
        expect(urls).toContain("https://cdn.example.com/s40/master.m3u8");
        expect(urls).not.toContain("https://cdn.example.com/s1/master.m3u8");

        fakeWebRequest.onBeforeRequest.trigger(
            makeBeforeRequestDetails({
                tabId: 1,
                type: "main_frame",
                url: "https://example.com/2",
            }),
        );
        expect((await discovery.scanTab(1)).videos).toEqual([]);
    });

    test("persists observations across worker restarts and honors pre-hydration clear", async () => {
        const firstWorker = createPageVideoDiscovery();
        const stop1 = firstWorker.start();
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({ tabId: 7, url: "https://cdn.example.com/a/master.m3u8" }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({ tabId: 8, url: "https://cdn.example.com/b/master.m3u8" }),
        );
        await firstWorker.scanTab(7);
        stop1();

        const secondWorker = createPageVideoDiscovery();
        expect((await secondWorker.scanTab(7)).videos).toMatchObject([
            { source: { kind: "hls", url: "https://cdn.example.com/a/master.m3u8" } },
        ]);

        const thirdWorker = createPageVideoDiscovery();
        cleanups.push(thirdWorker.start());
        fakeWebRequest.onBeforeRequest.trigger(
            makeBeforeRequestDetails({
                tabId: 7,
                type: "main_frame",
                url: "https://example.com/next",
            }),
        );
        expect((await thirdWorker.scanTab(7)).videos).toEqual([]);
        expect((await thirdWorker.scanTab(8)).videos).toHaveLength(1);
    });

    test("start() registers filtered webRequest + tabs listeners, handles frame/tab clears, and detaches on teardown", async () => {
        const discovery = createPageVideoDiscovery();
        const stop = discovery.start();
        cleanups.push(stop);

        expect(discovery.start()).toBe(stop);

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

        expect((await discovery.scanTab(tabId)).videos.map((video) => video.source.url)).toEqual([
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
        expect((await discovery.scanTab(tabId)).videos).toHaveLength(3);

        fakeWebRequest.onBeforeRequest.trigger(
            makeBeforeRequestDetails({
                tabId,
                frameId: 5,
                type: "sub_frame",
                url: "https://player.example.com/next",
            }),
        );
        expect((await discovery.scanTab(tabId)).videos.map((video) => video.source.url)).toEqual([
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
        expect((await discovery.scanTab(tabId)).videos).toEqual([]);

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId,
                frameId: 0,
                url: "https://cdn.example.com/repopulated/master.m3u8",
            }),
        );
        expect((await discovery.scanTab(tabId)).videos).toHaveLength(1);
        await fakeBrowser.tabs.onRemoved.trigger(tabId, {
            windowId: tab.windowId ?? 1,
            isWindowClosing: false,
        });
        expect((await discovery.scanTab(tabId)).videos).toEqual([]);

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
        expect((await discovery.scanTab(tabId)).videos).toEqual([]);
    });

    test("start() clears manifests on SPA URL changes while preserving them across initial commit and hash jumps", async () => {
        const discovery = createPageVideoDiscovery();
        cleanups.push(discovery.start());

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
        expect((await discovery.scanTab(tabId)).videos).toHaveLength(1);

        await fakeBrowser.tabs.onUpdated.trigger(
            tabId,
            { url: "https://www.twitch.tv/shroud" },
            tab,
        );
        expect((await discovery.scanTab(tabId)).videos).toHaveLength(1);

        await fakeBrowser.tabs.onUpdated.trigger(
            tabId,
            { url: "https://www.twitch.tv/shroud#chat" },
            tab,
        );
        expect((await discovery.scanTab(tabId)).videos).toHaveLength(1);

        await fakeBrowser.tabs.onUpdated.trigger(
            tabId,
            { url: "https://www.twitch.tv/directory" },
            tab,
        );
        expect((await discovery.scanTab(tabId)).videos).toEqual([]);
    });

    test("start() clears hydrated manifests on the first SPA URL change after a worker restart", async () => {
        const tab = await fakeBrowser.tabs.create({ url: "https://www.twitch.tv/shroud" });
        const tabId = tab.id!;

        const discovery1 = createPageVideoDiscovery();
        const stop1 = discovery1.start();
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
        expect((await discovery1.scanTab(tabId)).videos).toHaveLength(1);
        stop1();

        const discovery2 = createPageVideoDiscovery();
        cleanups.push(discovery2.start());

        await fakeBrowser.tabs.onUpdated.trigger(
            tabId,
            { url: "https://www.twitch.tv/directory" },
            tab,
        );
        expect((await discovery2.scanTab(tabId)).videos).toEqual([]);
    });

    test("observes requests and pairs them with scanned MSE frames", async () => {
        const discovery = createPageVideoDiscovery();
        const stop = discovery.start();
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

        cleanups.push(
            stubScriptingExecuteScript(async () => [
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
            ]),
        );

        expect((await discovery.scanTab(tabId)).videos).toMatchObject([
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
