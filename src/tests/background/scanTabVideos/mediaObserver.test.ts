import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from "bun:test";

import { fakeBrowser } from "@webext-core/fake-browser";

import { createPageVideoDiscovery } from "@/entrypoints/background/pageVideos";
import type { FrameScanResult } from "@/entrypoints/background/pageVideos/scanTabFrames";

import { fakeWebRequest, installFakeWebRequest } from "../../fakeWebRequest";
import { restoreFetchStubs, stubFetch } from "../../fetchStub";
import {
    buildMp4InitBytes,
    makeBeforeRequestDetails,
    makeCompletedDetails,
    stubScriptingExecuteScript,
} from "./helpers";

const cleanups: Array<() => void> = [];

function headers(entries: Record<string, string>): chrome.webRequest.HttpHeader[] {
    return Object.entries(entries).map(([name, value]) => ({ name, value }));
}

function emitCompleted(overrides: Partial<chrome.webRequest.OnCompletedDetails> = {}) {
    fakeWebRequest.onCompleted.trigger(makeCompletedDetails(overrides));
}

function emitBeforeRequest(overrides: Partial<chrome.webRequest.OnBeforeRequestDetails> = {}) {
    fakeWebRequest.onBeforeRequest.trigger(makeBeforeRequestDetails(overrides));
}

function stubMainFrame(frameUrl: string, videos: FrameScanResult["videos"], pageTitle?: string) {
    cleanups.push(
        stubScriptingExecuteScript(async () => [
            {
                frameId: 0,
                result: {
                    frameUrl,
                    ...(pageTitle ? { pageTitle } : {}),
                    iframes: [],
                    videos,
                },
            },
        ]),
    );
}

beforeEach(() => {
    fakeBrowser.reset();
    installFakeWebRequest();
    stubFetch(() => new Response(null, { status: 404 }));
});

afterEach(() => {
    restoreFetchStubs();
    while (cleanups.length > 0) {
        cleanups.pop()?.();
    }
});

describe("createPageVideoDiscovery", () => {
    test("observes HLS and DASH manifests while ignoring direct video, errors, extension URLs, and tabless requests", async () => {
        const discovery = createPageVideoDiscovery();
        cleanups.push(discovery.start());

        emitCompleted({ url: "https://cdn.example.com/live/master.m3u8" });
        emitCompleted({
            url: "https://cdn.example.com/stream/playlist",
            responseHeaders: headers({
                "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
            }),
        });
        emitCompleted({ url: "https://cdn.example.com/dash/manifest.mpd" });

        emitCompleted({
            type: "media",
            url: "https://cdn.example.com/video/clip.mp4",
            responseHeaders: headers({ "Content-Type": "video/mp4" }),
        });
        emitCompleted({ url: "https://cdn.example.com/fail.m3u8", statusCode: 404 });
        emitCompleted({ url: "chrome-extension://extension-id/player/master.m3u8" });
        emitCompleted({ url: "moz-extension://extension-id/player/manifest.mpd" });
        emitCompleted({ tabId: -1 });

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
            emitCompleted({ tabId: 1, url: `https://cdn.example.com/s${i}/master.m3u8` });
        }
        // Re-observing s0 refreshes its recency so s1 becomes the oldest entry evicted by s20.
        emitCompleted({ tabId: 1, url: "https://cdn.example.com/s0/master.m3u8" });
        emitCompleted({ tabId: 1, url: "https://cdn.example.com/s20/master.m3u8" });

        const urls = (await discovery.scanTab(1)).videos.map((video) => video.source.url);
        expect(urls).toHaveLength(20);
        expect(urls).toContain("https://cdn.example.com/s0/master.m3u8");
        expect(urls).toContain("https://cdn.example.com/s20/master.m3u8");
        expect(urls).not.toContain("https://cdn.example.com/s1/master.m3u8");

        emitBeforeRequest({ tabId: 1, type: "main_frame", url: "https://example.com/2" });
        expect(await discovery.scanTab(1)).toEqual({ videos: [], hasOffscreenVideo: false });
    });

    test("persists observations across worker restarts and honors pre-hydration clear", async () => {
        const firstWorker = createPageVideoDiscovery();
        const stop1 = firstWorker.start();
        emitCompleted({ tabId: 7, url: "https://cdn.example.com/a/master.m3u8" });
        emitCompleted({ tabId: 8, url: "https://cdn.example.com/b/master.m3u8" });
        await firstWorker.scanTab(7);
        stop1();

        const secondWorker = createPageVideoDiscovery();
        expect((await secondWorker.scanTab(7)).videos).toMatchObject([
            { source: { kind: "hls", url: "https://cdn.example.com/a/master.m3u8" } },
        ]);

        const thirdWorker = createPageVideoDiscovery();
        cleanups.push(thirdWorker.start());
        emitBeforeRequest({ tabId: 7, type: "main_frame", url: "https://example.com/next" });
        expect(await thirdWorker.scanTab(7)).toEqual({ videos: [], hasOffscreenVideo: false });
        expect((await thirdWorker.scanTab(8)).videos).toHaveLength(1);
    });

    test("start() registers filtered webRequest + tabs listeners, handles frame/tab clears, and detaches on teardown", async () => {
        const discovery = createPageVideoDiscovery();
        const stop = discovery.start();
        cleanups.push(stop);

        expect(discovery.start()).toBe(stop);

        expect(fakeWebRequest.onBeforeRequest.getRegistrations()).toEqual([
            { filter: { urls: ["<all_urls>"], types: ["main_frame", "sub_frame"] } },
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

        emitCompleted({
            tabId,
            frameId: 0,
            type: "xmlhttprequest",
            url: "https://cdn.example.com/main/master.m3u8",
        });
        emitCompleted({
            tabId,
            frameId: 5,
            type: "media",
            url: "https://cdn.example.com/sub5/stream.mpd",
        });
        emitCompleted({
            tabId,
            frameId: 6,
            type: "other",
            url: "https://cdn.example.com/sub6/playlist",
            responseHeaders: headers({ "Content-Type": "application/vnd.apple.mpegurl" }),
        });

        expect((await discovery.scanTab(tabId)).videos.map((video) => video.source.url)).toEqual([
            "https://cdn.example.com/main/master.m3u8",
            "https://cdn.example.com/sub5/stream.mpd",
            "https://cdn.example.com/sub6/playlist",
        ]);

        emitBeforeRequest({
            tabId,
            frameId: 5,
            type: "sub_frame",
            url: "chrome-extension://extension-id/embed.html",
        });
        expect((await discovery.scanTab(tabId)).videos).toHaveLength(3);

        emitBeforeRequest({
            tabId,
            frameId: 5,
            type: "sub_frame",
            url: "https://player.example.com/next",
        });
        expect((await discovery.scanTab(tabId)).videos.map((video) => video.source.url)).toEqual([
            "https://cdn.example.com/main/master.m3u8",
            "https://cdn.example.com/sub6/playlist",
        ]);

        emitBeforeRequest({
            tabId,
            frameId: 0,
            type: "main_frame",
            url: "https://example.com/other",
        });
        expect(await discovery.scanTab(tabId)).toEqual({ videos: [], hasOffscreenVideo: false });

        emitCompleted({
            tabId,
            frameId: 0,
            url: "https://cdn.example.com/repopulated/master.m3u8",
        });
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

        emitCompleted({ tabId, frameId: 0, url: "https://cdn.example.com/after-stop/master.m3u8" });
        expect(await discovery.scanTab(tabId)).toEqual({ videos: [], hasOffscreenVideo: false });
    });

    test("start() clears manifests on SPA URL changes while preserving them across initial commit and hash jumps", async () => {
        const discovery = createPageVideoDiscovery();
        cleanups.push(discovery.start());

        const tab = await fakeBrowser.tabs.create({ url: "https://www.twitch.tv/shroud" });
        const tabId = tab.id!;

        emitBeforeRequest({ tabId, type: "main_frame", url: "https://www.twitch.tv/shroud" });
        emitCompleted({
            tabId,
            frameId: 0,
            type: "xmlhttprequest",
            url: "https://usher.ttvnw.net/api/channel/hls/shroud.m3u8",
        });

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
        emitBeforeRequest({ tabId, type: "main_frame", url: "https://www.twitch.tv/shroud" });
        emitCompleted({
            tabId,
            frameId: 0,
            type: "xmlhttprequest",
            url: "https://usher.ttvnw.net/api/channel/hls/shroud.m3u8",
        });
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

        emitCompleted({
            tabId,
            frameId: 0,
            type: "xmlhttprequest",
            url: "https://cdn.example.com/live/master.m3u8",
        });
        stubMainFrame(
            "https://example.com/watch",
            [{ currentSrc: "blob:https://example.com/stream", sources: [], isPlaying: true }],
            "Detected Stream",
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

        emitCompleted({
            tabId: 10,
            url: "https://cdn.example.com/media/clip-video.mp4",
            statusCode: 206,
            responseHeaders: headers({
                "Content-Type": "video/mp4",
                "Content-Range": "bytes 0-65535/12000000",
                "Content-Length": "65536",
            }),
        });
        emitCompleted({
            tabId: 10,
            url: "https://cdn.example.com/media/clip-audio.mp4",
            statusCode: 206,
            responseHeaders: headers({
                "Content-Type": "audio/mp4",
                "Content-Range": "bytes 0-16383/1800000",
                "Content-Length": "16384",
            }),
        });

        // Without an MSE <video> element, progressive tracks are never emitted as orphans.
        expect(await discovery.scanTab(10)).toEqual({ videos: [], hasOffscreenVideo: false });

        stubMainFrame(
            "https://social.example.com/feed",
            [
                {
                    currentSrc: "blob:https://social.example.com/mse-1",
                    sources: [],
                    durationSeconds: 90,
                    videoHeight: 1080,
                    isPlaying: true,
                    viewportRatio: 1,
                },
            ],
            "Clip Post",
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
                        sizeBytes: 13_800_000,
                    },
                },
            ],
        });
    });

    test("probes MP4 init headers on demand, distinguishes audio served as video/mp4, and caches probes across scans", async () => {
        const discovery = createPageVideoDiscovery();
        cleanups.push(discovery.start());

        const initFixtures = {
            "main-video": {
                bytes: buildMp4InitBytes({
                    handlers: ["vide"],
                    durationSeconds: 446.07,
                    width: 720,
                    height: 1280,
                    fragmented: true,
                }),
                total: 10_985_521,
            },
            "main-audio": {
                bytes: buildMp4InitBytes({
                    handlers: ["soun"],
                    durationSeconds: 446.19,
                    fragmented: true,
                    mdiaTailBytes: 10_000,
                    truncateAt: 4096,
                }),
                total: 2_947_772,
            },
            "neighbor-video": {
                bytes: buildMp4InitBytes({
                    handlers: ["vide"],
                    durationSeconds: 90,
                    width: 360,
                    height: 640,
                    fragmented: true,
                }),
                total: 946_584,
            },
        };

        const probedUrls: string[] = [];
        const probeCredentials: Array<RequestCredentials | undefined> = [];
        stubFetch((input, init) => {
            const url = typeof input === "string" ? input : input.href;
            probedUrls.push(url);
            probeCredentials.push(init?.credentials);
            const fixture = url.includes("main-video")
                ? initFixtures["main-video"]
                : url.includes("main-audio")
                  ? initFixtures["main-audio"]
                  : initFixtures["neighbor-video"];
            return new Response(fixture.bytes, {
                status: 206,
                headers: {
                    "Content-Range": `bytes 0-${fixture.bytes.byteLength - 1}/${fixture.total}`,
                },
            });
        });

        emitCompleted({
            tabId: 13,
            url: "https://cdn.example.com/main-video.mp4?bytestart=0&byteend=65535",
            responseHeaders: headers({ "Content-Type": "video/mp4", "Content-Length": "65536" }),
        });
        emitCompleted({
            tabId: 13,
            url: "https://cdn.example.com/neighbor-video.mp4?bytestart=0&byteend=32767",
            responseHeaders: headers({ "Content-Type": "video/mp4", "Content-Length": "32768" }),
        });
        emitCompleted({
            tabId: 13,
            url: "https://cdn.example.com/main-audio.mp4?bytestart=0&byteend=16383",
            responseHeaders: headers({ "Content-Type": "video/mp4", "Content-Length": "16384" }),
        });

        stubMainFrame(
            "https://www.facebook.com/reel/123",
            [
                {
                    sources: [],
                    hasLoadedMedia: true,
                    durationSeconds: 446.19,
                    videoWidth: 720,
                    videoHeight: 1280,
                    isPlaying: true,
                    viewportRatio: 1,
                },
            ],
            "Facebook",
        );

        const firstScan = await discovery.scanTab(13);
        expect(firstScan).toEqual({
            hasOffscreenVideo: false,
            videos: [
                {
                    id: "direct:https://cdn.example.com/main-video.mp4",
                    isPlaying: true,
                    currentResolution: 720,
                    source: {
                        kind: "direct",
                        url: "https://cdn.example.com/main-video.mp4",
                        durationSeconds: 446.19,
                        videoHeight: 720,
                        sizeBytes: 13_933_293,
                    },
                },
            ],
        });
        expect(probedUrls).toHaveLength(3);
        // Page-chosen URLs must not receive cross-origin cookies from header probes.
        expect(probeCredentials).toEqual([undefined, undefined, undefined]);

        // Second scan reuses cached probes without re-fetching any track headers.
        expect(await discovery.scanTab(13)).toEqual(firstScan);
        expect(probedUrls).toHaveLength(3);
    });

    test("normalizes byte-range query parameters, preserves signed query encoding, and ignores segments and tiny assets", async () => {
        const discovery = createPageVideoDiscovery();
        cleanups.push(discovery.start());

        emitCompleted({
            tabId: 11,
            url: "https://cdn.example.com/v/track.mp4?sig=a%2Bb%3Dc&bytestart=0&byteend=65535",
            responseHeaders: headers({ "Content-Type": "video/mp4", "Content-Length": "65536" }),
        });
        emitCompleted({
            tabId: 11,
            url: "https://cdn.example.com/v/track.mp4?sig=a%2Bb%3Dc&bytestart=65536&byteend=131071",
            responseHeaders: headers({ "Content-Type": "video/mp4", "Content-Length": "65536" }),
        });
        emitCompleted({
            tabId: 11,
            url: "https://cdn.example.com/v/audio.m4a?range=0-32767&token=xyz",
            responseHeaders: headers({ "Content-Type": "audio/mp4", "Content-Length": "32768" }),
        });
        emitCompleted({
            tabId: 11,
            url: "https://cdn.example.com/v/seg1.m4s",
            responseHeaders: headers({ "Content-Type": "video/mp4", "Content-Length": "500000" }),
        });
        emitCompleted({
            tabId: 11,
            url: "https://cdn.example.com/v/chunk.ts",
            responseHeaders: headers({ "Content-Type": "video/mp2t", "Content-Length": "500000" }),
        });
        emitCompleted({
            tabId: 11,
            url: "https://cdn.example.com/v/ui-click.mp3",
            responseHeaders: headers({ "Content-Type": "audio/mpeg", "Content-Length": "4096" }),
        });

        stubMainFrame("https://social.example.com/post", [
            { sources: [], hasLoadedMedia: true, isPlaying: true, viewportRatio: 1 },
        ]);

        expect((await discovery.scanTab(11)).videos).toEqual([
            {
                id: "direct:https://cdn.example.com/v/track.mp4?sig=a%2Bb%3Dc",
                isPlaying: true,
                source: {
                    kind: "direct",
                    url: "https://cdn.example.com/v/track.mp4?sig=a%2Bb%3Dc",
                },
            },
        ]);
    });

    test("keeps manifests authoritative over progressive tracks even after a burst of progressive tracks", async () => {
        const discovery = createPageVideoDiscovery();
        cleanups.push(discovery.start());

        emitCompleted({ tabId: 12, url: "https://cdn.example.com/stream/master.m3u8" });
        for (let i = 0; i < 25; i++) {
            emitCompleted({
                tabId: 12,
                url: `https://cdn.example.com/stream/part-${i}.mp4`,
                statusCode: 206,
                responseHeaders: headers({
                    "Content-Type": "video/mp4",
                    "Content-Range": "bytes 0-65535/2000000",
                }),
            });
        }

        stubMainFrame("https://video.example.com/watch", [
            {
                currentSrc: "blob:https://video.example.com/hls",
                sources: [],
                isPlaying: true,
                viewportRatio: 1,
            },
        ]);

        expect((await discovery.scanTab(12)).videos).toMatchObject([
            { source: { kind: "hls", url: "https://cdn.example.com/stream/master.m3u8" } },
        ]);
    });

    test("skips header probes when all MSE players in a frame are off-screen and paused", async () => {
        const discovery = createPageVideoDiscovery();
        cleanups.push(discovery.start());

        let probeCalls = 0;
        stubFetch(() => {
            probeCalls++;
            return new Response(null, { status: 404 });
        });

        emitCompleted({
            tabId: 14,
            url: "https://cdn.example.com/offscreen.mp4?bytestart=0&byteend=65535",
            responseHeaders: headers({ "Content-Type": "video/mp4", "Content-Length": "65536" }),
        });
        stubMainFrame("https://social.example.com/feed", [
            { sources: [], hasLoadedMedia: true, isPlaying: false, viewportRatio: 0 },
        ]);

        expect(await discovery.scanTab(14)).toEqual({ videos: [], hasOffscreenVideo: true });
        expect(probeCalls).toBe(0);
    });

    test("skips header probes for MSE players inside an off-screen parent iframe", async () => {
        const discovery = createPageVideoDiscovery();
        cleanups.push(discovery.start());

        let probeCalls = 0;
        stubFetch(() => {
            probeCalls++;
            return new Response(null, { status: 404 });
        });

        emitCompleted({
            tabId: 16,
            frameId: 7,
            url: "https://cdn.example.com/iframe.mp4?bytestart=0&byteend=65535",
            responseHeaders: headers({ "Content-Type": "video/mp4", "Content-Length": "65536" }),
        });
        cleanups.push(
            stubScriptingExecuteScript(async () => [
                {
                    frameId: 0,
                    result: {
                        frameUrl: "https://social.example.com/feed",
                        iframes: [
                            {
                                url: "https://player.example.com/embed",
                                order: 0,
                                viewportRatio: 0,
                            },
                        ],
                        videos: [],
                    },
                },
                {
                    frameId: 7,
                    result: {
                        frameUrl: "https://player.example.com/embed",
                        iframes: [],
                        videos: [
                            {
                                sources: [],
                                hasLoadedMedia: true,
                                isPlaying: false,
                                viewportRatio: 1,
                            },
                        ],
                    },
                },
            ]),
        );

        expect(await discovery.scanTab(16)).toEqual({ videos: [], hasOffscreenVideo: true });
        expect(probeCalls).toBe(0);
    });

    test("rotates failed header probes so stalled tracks cannot starve later candidates", async () => {
        jest.useFakeTimers();
        const timeoutSpy = spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
            const controller = new AbortController();
            setTimeout(
                () =>
                    controller.abort(new DOMException("The operation timed out.", "TimeoutError")),
                ms,
            );
            return controller.signal;
        });
        const discovery = createPageVideoDiscovery();
        cleanups.push(discovery.start());

        const requestedUrls: string[] = [];
        stubFetch((input, init) => {
            const url = typeof input === "string" ? input : input.href;
            requestedUrls.push(url);
            if (url.includes("active")) return new Response(null, { status: 404 });
            return new Promise<Response>((_resolve, reject) => {
                const signal = init?.signal;
                if (!signal) return;
                const rejectOnAbort = () => reject(signal.reason);
                if (signal.aborted) {
                    rejectOnAbort();
                    return;
                }
                signal.addEventListener("abort", rejectOnAbort, { once: true });
            });
        });

        // Six larger preloads sort ahead of the active seventh track.
        for (let i = 0; i < 6; i++) {
            emitCompleted({
                tabId: 15,
                url: `https://cdn.example.com/stalled-${i}.mp4?bytestart=0&byteend=65535`,
                responseHeaders: headers({
                    "Content-Type": "video/mp4",
                    "Content-Length": String(700_000 - i * 10_000),
                }),
            });
        }
        emitCompleted({
            tabId: 15,
            url: "https://cdn.example.com/active.mp4?bytestart=0&byteend=65535",
            responseHeaders: headers({ "Content-Type": "video/mp4", "Content-Length": "100000" }),
        });
        stubMainFrame("https://social.example.com/feed", [
            { sources: [], hasLoadedMedia: true, isPlaying: true, viewportRatio: 1 },
        ]);

        try {
            const firstScan = discovery.scanTab(15);
            await jest.advanceTimersByTimeAsync(0);
            expect(requestedUrls).toHaveLength(6);
            expect(requestedUrls.some((url) => url.includes("active"))).toBe(false);
            await jest.advanceTimersByTimeAsync(2_000);
            await firstScan;

            requestedUrls.length = 0;
            const secondScan = discovery.scanTab(15);
            await jest.advanceTimersByTimeAsync(0);
            // The never-attempted active track now sorts ahead of the stalled probes.
            expect(requestedUrls[0]).toContain("active");
            await jest.advanceTimersByTimeAsync(2_000);
            await secondScan;
        } finally {
            timeoutSpy.mockRestore();
            jest.clearAllTimers();
            jest.useRealTimers();
        }
    });
});
