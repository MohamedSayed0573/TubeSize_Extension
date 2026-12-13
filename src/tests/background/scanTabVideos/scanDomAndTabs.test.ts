import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { fakeBrowser } from "@webext-core/fake-browser";

import { createPageVideoDiscovery } from "@/entrypoints/background/pageVideos";
import { scanFrameDom } from "@/entrypoints/background/pageVideos/scanTabFrames";

import { fakeWebRequest, installFakeWebRequest } from "../../fakeWebRequest";
import { makeCompletedDetails, makeVideo, stubScriptingExecuteScript } from "./helpers";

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

describe("scanTabVideos and scanFrameDom", () => {
    test("scanTab resolves playing tab stream and returns empty list on restricted pages", async () => {
        const discovery = createPageVideoDiscovery();
        cleanups.push(discovery.start());

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({ tabId: 42, url: "https://cdn.example.com/live/master.m3u8" }),
        );

        const restoreLive = stubScriptingExecuteScript(async () => [
            {
                frameId: 0,
                result: {
                    frameUrl: "https://example.com/live",
                    pageTitle: "Live Page",
                    iframes: [],
                    videos: [
                        makeVideo({ currentSrc: "blob:https://example.com/live", isPlaying: true }),
                    ],
                },
            },
        ]);
        const detected = await discovery.scanTab(42);
        restoreLive();

        expect(detected).toEqual({
            hasOffscreenVideo: false,
            videos: [
                {
                    id: "hls:https://cdn.example.com/live/master.m3u8",
                    title: "Live Page",
                    isPlaying: true,
                    source: { kind: "hls", url: "https://cdn.example.com/live/master.m3u8" },
                },
            ],
        });

        cleanups.push(
            stubScriptingExecuteScript(async () => {
                throw new Error("Cannot access a chrome:// URL");
            }),
        );
        expect(await discovery.scanTab(99)).toEqual({ videos: [], hasOffscreenVideo: false });
    });

    test("scanFrameDom collects document iframes and videos inside open and closed shadow roots in DOM order", () => {
        document.title = "Shadow Page";

        const iframe = document.createElement("iframe");
        iframe.setAttribute("data-src", "https://www.youtube.com/embed/yaodD79Q4iE");
        iframe.title = "Lazy YouTube";
        document.body.append(iframe);

        const openHost = document.createElement("div");
        const openShadow = openHost.attachShadow({ mode: "open" });
        const openVideo = document.createElement("video");
        openVideo.setAttribute("aria-label", "Shadow Clip");
        const source = document.createElement("source");
        source.setAttribute("src", "https://assets.example.com/clips/shadow.mp4");
        source.type = "video/mp4";
        openVideo.append(source);
        openShadow.append(openVideo);
        document.body.append(openHost);

        const closedHost = document.createElement("div");
        const closedShadow = closedHost.attachShadow({ mode: "closed" });
        const closedVideo = document.createElement("video");
        closedVideo.setAttribute("aria-label", "Closed Shadow Clip");
        closedVideo.setAttribute("src", "https://assets.example.com/clips/closed.mp4");
        closedShadow.append(closedVideo);
        document.body.append(closedHost);

        const originalDom = chrome.dom;
        Object.defineProperty(chrome, "dom", {
            configurable: true,
            value: {
                openOrClosedShadowRoot: (element: HTMLElement) =>
                    element === closedHost ? closedShadow : element.shadowRoot,
            },
        });
        try {
            const scan = scanFrameDom();
            expect(scan.pageTitle).toBe("Shadow Page");
            expect(scan.iframes).toMatchObject([
                {
                    url: "https://www.youtube.com/embed/yaodD79Q4iE",
                    title: "Lazy YouTube",
                    order: 0,
                },
            ]);
            expect(scan.videos).toMatchObject([
                {
                    title: "Shadow Clip",
                    order: 1,
                    sources: [
                        {
                            url: "https://assets.example.com/clips/shadow.mp4",
                            type: "video/mp4",
                        },
                    ],
                },
                {
                    title: "Closed Shadow Clip",
                    order: 2,
                    sources: [{ url: "https://assets.example.com/clips/closed.mp4" }],
                },
            ]);
        } finally {
            Object.defineProperty(chrome, "dom", {
                configurable: true,
                value: originalDom,
            });
        }
    });

    test("scanFrameDom reports viewport intersection ratio and hasLoadedMedia for source-less MSE videos", () => {
        Object.defineProperty(window, "innerWidth", { configurable: true, value: 1000 });
        Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });

        const visibleVideo = document.createElement("video");
        visibleVideo.getBoundingClientRect = () =>
            ({
                left: 0,
                top: 0,
                right: 400,
                bottom: 200,
                width: 400,
                height: 200,
            }) as DOMRect;
        Object.defineProperty(visibleVideo, "readyState", { configurable: true, value: 2 });
        Object.defineProperty(visibleVideo, "mediaKeys", { configurable: true, value: {} });

        const offscreenVideo = document.createElement("video");
        offscreenVideo.getBoundingClientRect = () =>
            ({
                left: 0,
                top: 1200,
                right: 400,
                bottom: 1400,
                width: 400,
                height: 200,
            }) as DOMRect;

        const partialIframe = document.createElement("iframe");
        partialIframe.setAttribute("data-src", "https://www.youtube.com/embed/yaodD79Q4iE");
        partialIframe.getBoundingClientRect = () =>
            ({
                left: 0,
                top: 700,
                right: 400,
                bottom: 900,
                width: 400,
                height: 200,
            }) as DOMRect;

        document.body.append(visibleVideo, offscreenVideo, partialIframe);

        const scan = scanFrameDom();
        expect(scan.videos).toMatchObject([
            { hasLoadedMedia: true, hasMediaKeys: true, viewportRatio: 1 },
            { hasLoadedMedia: false, hasMediaKeys: false, viewportRatio: 0 },
        ]);
        expect(scan.iframes).toMatchObject([
            { url: "https://www.youtube.com/embed/yaodD79Q4iE", viewportRatio: 0.5 },
        ]);
    });
});
