import { describe, expect, test } from "bun:test";

import { createManifestObserver } from "@/entrypoints/background/manifestObserver";

import { createMemoryStorage, makeRequest } from "./helpers";

describe("createManifestObserver", () => {
    test("observes HLS and DASH manifests while ignoring non-manifests, errors, and tabless requests", async () => {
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

        // Ignored: direct video, error response, tabless request.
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

    test("tracks embedded sub_frame URLs and clears only navigated subframe media", async () => {
        const registry = createManifestObserver({ storage: null });
        registry.observeSubFrame(12, 5, "https://www.youtube.com/embed/bHQqvYy5KYo?enablejsapi=1");
        registry.observeSubFrame(12, 6, "https://example.com/non-embed");
        expect(registry.getFrameUrl(12, 5)).toBe(
            "https://www.youtube.com/embed/bHQqvYy5KYo?enablejsapi=1",
        );
        expect(registry.getFrameUrl(12, 6)).toBeUndefined();

        registry.observeRequest(
            makeRequest({ tabId: 12, frameId: 0, url: "https://cdn.example.com/main/master.m3u8" }),
        );
        registry.observeRequest(
            makeRequest({ tabId: 12, frameId: 5, url: "https://cdn.example.com/sub/old.m3u8" }),
        );

        registry.observeSubFrame(12, 5, "https://example.com/other");
        expect(registry.getFrameUrl(12, 5)).toBeUndefined();
        expect((await registry.getManifests(12)).map((entry) => entry.url)).toEqual([
            "https://cdn.example.com/main/master.m3u8",
        ]);
    });
});
