import { describe, expect, test } from "bun:test";

import { createManifestObserver } from "@/entrypoints/background/pageVideos/manifestObserver";
import { scanFrameDom, scanTabVideos } from "@/entrypoints/background/pageVideos/scanTabVideos";

import { makeRequest, makeVideo } from "./helpers";

describe("scanTabVideos and scanFrameDom", () => {
    test("scanTabVideos resolves playing tab stream and returns empty list on restricted pages", async () => {
        const registry = createManifestObserver({ storage: null });
        registry.observeRequest(
            makeRequest({ tabId: 42, url: "https://cdn.example.com/live/master.m3u8" }),
        );

        const detected = await scanTabVideos(42, registry, async () => [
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
        expect(detected).toMatchObject([
            {
                title: "Live Page",
                isPlaying: true,
                source: { kind: "hls", url: "https://cdn.example.com/live/master.m3u8" },
            },
        ]);

        const restricted = await scanTabVideos(99, registry, async () => {
            throw new Error("Cannot access a chrome:// URL");
        });
        expect(restricted).toEqual([]);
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
});
