import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { fakeBrowser } from "@webext-core/fake-browser";

import { createPageVideoDiscovery } from "@/entrypoints/background/pageVideos";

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
    test("observes HLS and DASH manifests while ignoring direct video, errors, extension URLs, and tabless requests", async () => {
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

    test("deduplicates URLs, enforces per-tab bounds, and clears on main-frame navigation", async () => {
        const discovery = createPageVideoDiscovery();
        cleanups.push(discovery.start());

        for (let i = 0; i < 20; i++) {
            fakeWebRequest.onCompleted.trigger(
                makeCompletedDetails({
                    tabId: 1,
                    url: `https://cdn.example.com/s${i}/master.m3u8`,
                }),
            );
        }
        // Re-observing s0 refreshes its recency so s1 becomes the oldest entry evicted by s20.
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({ tabId: 1, url: "https://cdn.example.com/s0/master.m3u8" }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({ tabId: 1, url: "https://cdn.example.com/s20/master.m3u8" }),
        );

        const urls = (await discovery.scanTab(1)).videos.map((video) => video.source.url);
        expect(urls).toHaveLength(20);
        expect(urls).toContain("https://cdn.example.com/s0/master.m3u8");
        expect(urls).toContain("https://cdn.example.com/s20/master.m3u8");
        expect(urls).not.toContain("https://cdn.example.com/s1/master.m3u8");

        fakeWebRequest.onBeforeRequest.trigger(
            makeBeforeRequestDetails({
                tabId: 1,
                type: "main_frame",
                url: "https://example.com/2",
            }),
        );
        expect(await discovery.scanTab(1)).toEqual({ videos: [], hasOffscreenVideo: false });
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
        expect(await thirdWorker.scanTab(7)).toEqual({ videos: [], hasOffscreenVideo: false });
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
        expect(await discovery.scanTab(tabId)).toEqual({ videos: [], hasOffscreenVideo: false });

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
        expect(await discovery.scanTab(tabId)).toEqual({ videos: [], hasOffscreenVideo: false });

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
        expect(await discovery.scanTab(tabId)).toEqual({ videos: [], hasOffscreenVideo: false });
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
        expect(await discovery.scanTab(tabId)).toEqual({ videos: [], hasOffscreenVideo: false });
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
        expect(await discovery2.scanTab(tabId)).toEqual({ videos: [], hasOffscreenVideo: false });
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

    test("observes progressive video and audio tracks with Content-Range totals and pairs them with MSE players", async () => {
        const discovery = createPageVideoDiscovery();
        cleanups.push(discovery.start());

        // Video track with HTTP 206 Content-Range total
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: 10,
                frameId: 0,
                url: "https://cdn.example.com/media/clip-video.mp4",
                statusCode: 206,
                responseHeaders: [
                    { name: "Content-Type", value: "video/mp4" },
                    { name: "Content-Range", value: "bytes 0-65535/12000000" },
                    { name: "Content-Length", value: "65536" },
                ],
            }),
        );
        // Separate progressive audio track with HTTP 206 Content-Range total
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: 10,
                frameId: 0,
                url: "https://cdn.example.com/media/clip-audio.mp4",
                statusCode: 206,
                responseHeaders: [
                    { name: "Content-Type", value: "audio/mp4" },
                    { name: "Content-Range", value: "bytes 0-16383/1800000" },
                    { name: "Content-Length", value: "16384" },
                ],
            }),
        );

        // Without an MSE <video> element, progressive tracks are never emitted as orphans.
        expect(await discovery.scanTab(10)).toEqual({ videos: [], hasOffscreenVideo: false });

        cleanups.push(
            stubScriptingExecuteScript(async () => [
                {
                    frameId: 0,
                    result: {
                        frameUrl: "https://social.example.com/feed",
                        pageTitle: "Clip Post",
                        iframes: [],
                        videos: [
                            {
                                currentSrc: "blob:https://social.example.com/mse-1",
                                sources: [],
                                durationSeconds: 90,
                                videoHeight: 1080,
                                isPlaying: true,
                                viewportRatio: 1,
                            },
                        ],
                    },
                },
            ]),
        );

        expect(await discovery.scanTab(10)).toEqual({
            hasOffscreenVideo: false,
            videos: [
                {
                    id: "direct:https://cdn.example.com/media/clip-video.mp4",
                    title: "Clip Post",
                    isPlaying: true,
                    currentResolution: 1080,
                    source: {
                        kind: "direct",
                        url: "https://cdn.example.com/media/clip-video.mp4",
                        durationSeconds: 90,
                        videoHeight: 1080,
                        sizeBytes: 12_000_000,
                        audio: {
                            url: "https://cdn.example.com/media/clip-audio.mp4",
                            sizeBytes: 1_800_000,
                        },
                    },
                },
            ],
        });
    });

    test("normalizes byte-range query parameters, preserves signed query encoding, and ignores segments and tiny assets", async () => {
        const discovery = createPageVideoDiscovery();
        cleanups.push(discovery.start());

        // Query-ranged progressive video chunks with signed query params
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: 11,
                frameId: 0,
                url: "https://cdn.example.com/v/track.mp4?sig=a%2Bb%3Dc&bytestart=0&byteend=65535",
                statusCode: 200,
                responseHeaders: [
                    { name: "Content-Type", value: "video/mp4" },
                    { name: "Content-Length", value: "65536" },
                ],
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: 11,
                frameId: 0,
                url: "https://cdn.example.com/v/track.mp4?sig=a%2Bb%3Dc&bytestart=65536&byteend=131071",
                statusCode: 200,
                responseHeaders: [
                    { name: "Content-Type", value: "video/mp4" },
                    { name: "Content-Length", value: "65536" },
                ],
            }),
        );
        // Query-ranged audio track using `range=`
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: 11,
                frameId: 0,
                url: "https://cdn.example.com/v/audio.m4a?range=0-32767&token=xyz",
                statusCode: 200,
                responseHeaders: [
                    { name: "Content-Type", value: "audio/mp4" },
                    { name: "Content-Length", value: "32768" },
                ],
            }),
        );
        // Ignored segment types and tiny unranged assets
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: 11,
                frameId: 0,
                url: "https://cdn.example.com/v/seg1.m4s",
                responseHeaders: [
                    { name: "Content-Type", value: "video/mp4" },
                    { name: "Content-Length", value: "500000" },
                ],
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: 11,
                frameId: 0,
                url: "https://cdn.example.com/v/chunk.ts",
                responseHeaders: [
                    { name: "Content-Type", value: "video/mp2t" },
                    { name: "Content-Length", value: "500000" },
                ],
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: 11,
                frameId: 0,
                url: "https://cdn.example.com/v/ui-click.mp3",
                responseHeaders: [
                    { name: "Content-Type", value: "audio/mpeg" },
                    { name: "Content-Length", value: "4096" },
                ],
            }),
        );

        cleanups.push(
            stubScriptingExecuteScript(async () => [
                {
                    frameId: 0,
                    result: {
                        frameUrl: "https://social.example.com/post",
                        iframes: [],
                        videos: [
                            {
                                sources: [],
                                hasLoadedMedia: true,
                                isPlaying: true,
                                viewportRatio: 1,
                            },
                        ],
                    },
                },
            ]),
        );

        expect((await discovery.scanTab(11)).videos).toEqual([
            {
                id: "direct:https://cdn.example.com/v/track.mp4?sig=a%2Bb%3Dc",
                isPlaying: true,
                source: {
                    kind: "direct",
                    url: "https://cdn.example.com/v/track.mp4?sig=a%2Bb%3Dc",
                    audio: {
                        url: "https://cdn.example.com/v/audio.m4a?token=xyz",
                    },
                },
            },
        ]);
    });

    test("keeps manifests authoritative over progressive tracks even after a burst of progressive tracks", async () => {
        const discovery = createPageVideoDiscovery();
        cleanups.push(discovery.start());

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: 12,
                frameId: 0,
                url: "https://cdn.example.com/stream/master.m3u8",
            }),
        );
        for (let i = 0; i < 25; i++) {
            fakeWebRequest.onCompleted.trigger(
                makeCompletedDetails({
                    tabId: 12,
                    frameId: 0,
                    url: `https://cdn.example.com/stream/part-${i}.mp4`,
                    statusCode: 206,
                    responseHeaders: [
                        { name: "Content-Type", value: "video/mp4" },
                        { name: "Content-Range", value: "bytes 0-65535/2000000" },
                    ],
                }),
            );
        }

        cleanups.push(
            stubScriptingExecuteScript(async () => [
                {
                    frameId: 0,
                    result: {
                        frameUrl: "https://video.example.com/watch",
                        iframes: [],
                        videos: [
                            {
                                currentSrc: "blob:https://video.example.com/hls",
                                sources: [],
                                isPlaying: true,
                                viewportRatio: 1,
                            },
                        ],
                    },
                },
            ]),
        );

        expect((await discovery.scanTab(12)).videos).toMatchObject([
            {
                source: {
                    kind: "hls",
                    url: "https://cdn.example.com/stream/master.m3u8",
                },
            },
        ]);
    });
});
