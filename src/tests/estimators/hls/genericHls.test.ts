import { describe, expect, test } from "bun:test";

import { Effect } from "effect";

import { estimateGenericHls } from "@/entrypoints/background/media/hls";

import { effectTest } from "../../effectTest";
import { stubFetch } from "../../fetchStub";

function makeByteRangeVod(initBytes: number, segBytes: readonly number[]): string {
    return [
        "#EXTM3U",
        "#EXT-X-VERSION:7",
        "#EXT-X-PLAYLIST-TYPE:VOD",
        `#EXT-X-MAP:URI="init.mp4",BYTERANGE="${initBytes}@0"`,
        ...segBytes.flatMap((len, idx) => [
            "#EXTINF:5.0,",
            `#EXT-X-BYTERANGE:${len}@${initBytes + idx * len}`,
            "media.mp4",
        ]),
        "#EXT-X-ENDLIST",
    ].join("\n");
}

function makeLongVod(prefix: string): string {
    return [
        "#EXTM3U",
        "#EXT-X-PLAYLIST-TYPE:VOD",
        ...Array.from({ length: 20 }, (_, i) => `#EXTINF:5.0,\n${prefix}-${i}.ts`),
        "#EXT-X-ENDLIST",
    ].join("\n");
}

describe("estimateGenericHls", () => {
    test(
        "uses AVERAGE-BANDWIDTH, deduplicates by resolution, and uses explicit duration for VOD",
        effectTest(function* () {
            const master = [
                "#EXTM3U",
                "#EXT-X-VERSION:4",
                "#EXT-X-STREAM-INF:BANDWIDTH=6000000,AVERAGE-BANDWIDTH=4000000,RESOLUTION=1920x1080",
                "1080p-low.m3u8",
                "#EXT-X-STREAM-INF:BANDWIDTH=8000000,AVERAGE-BANDWIDTH=4800000,RESOLUTION=1920x1080",
                "1080p-high.m3u8",
                "#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720",
                "720p.m3u8",
                "#EXT-X-STREAM-INF:BANDWIDTH=128000",
                "audio.m3u8",
            ].join("\n");

            const vodVariant = [
                "#EXTM3U",
                "#EXT-X-PLAYLIST-TYPE:VOD",
                "#EXTINF:10.0,",
                "seg0.ts",
                "#EXT-X-ENDLIST",
            ].join("\n");

            stubFetch((input) => {
                if (input.toString() === "https://cdn.example.com/videos/master.m3u8") {
                    return new Response(master, { status: 200 });
                }
                return new Response(vodVariant, { status: 200 });
            });

            const result = yield* estimateGenericHls("https://cdn.example.com/videos/master.m3u8", {
                durationSeconds: 100,
                title: "Demo Stream",
            });

            expect(result).toEqual({
                platform: "generic",
                contentType: "vod",
                title: "Demo Stream",
                durationSeconds: 100,
                formats: [
                    {
                        kind: "vod",
                        resolution: 1080,
                        sizeBytes: 60_000_000,
                        sizePerSecondBytes: 600_000,
                    },
                    {
                        kind: "vod",
                        resolution: 720,
                        sizeBytes: 30_000_000,
                        sizePerSecondBytes: 300_000,
                    },
                ],
            });
        }),
    );

    test(
        "resolves relative variant playlist to detect VOD duration and falls back to live when open",
        effectTest(function* () {
            const master = [
                "#EXTM3U",
                "#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1280x720",
                "variants/720p.m3u8",
            ].join("\n");
            const vodVariant = [
                "#EXTM3U",
                "#EXT-X-PLAYLIST-TYPE:VOD",
                "#EXT-X-TARGETDURATION:6",
                "#EXTINF:6.0,",
                "seg0.ts",
                "#EXTINF:4.0,",
                "seg1.ts",
                "#EXT-X-ENDLIST",
            ].join("\n");

            const seenCredentials: Array<RequestCredentials | undefined> = [];
            stubFetch((input, init) => {
                seenCredentials.push(init?.credentials);
                const url = input.toString();
                if (url === "https://cdn.example.com/hls/master.m3u8") {
                    return new Response(master, { status: 200 });
                }
                if (url === "https://cdn.example.com/hls/variants/720p.m3u8") {
                    return new Response(vodVariant, { status: 200 });
                }
                return new Response("Not found", { status: 404 });
            });

            const vodEstimate = yield* estimateGenericHls(
                "https://cdn.example.com/hls/master.m3u8",
            );

            expect(seenCredentials).toEqual(["include", "include", "include", "include"]);
            expect(vodEstimate).toEqual({
                platform: "generic",
                contentType: "vod",
                durationSeconds: 10,
                formats: [
                    {
                        kind: "vod",
                        resolution: 720,
                        sizeBytes: 5_000_000,
                        sizePerSecondBytes: 500_000,
                    },
                ],
            });

            const liveVariant = [
                "#EXTM3U",
                "#EXT-X-TARGETDURATION:2",
                "#EXTINF:2.0,",
                "seg0.ts",
                "#EXTINF:2.0,",
                "seg1.ts",
            ].join("\n");

            stubFetch((input) => {
                if (input.toString() === "https://cdn.example.com/hls/master.m3u8") {
                    return new Response(master, { status: 200 });
                }
                return new Response(liveVariant, { status: 200 });
            });

            const liveEstimate = yield* estimateGenericHls(
                "https://cdn.example.com/hls/master.m3u8",
                {
                    durationSeconds: 300,
                },
            );

            expect(liveEstimate).toEqual({
                platform: "generic",
                contentType: "live",
                formats: [{ kind: "live", resolution: 720, sizePerSecondBytes: 500_000 }],
            });
        }),
    );

    test(
        "throws no_formats for empty or segment-only HLS playlists without master variants",
        effectTest(function* () {
            const mediaPlaylist = [
                "#EXTM3U",
                "#EXT-X-TARGETDURATION:4",
                "#EXTINF:4.0,",
                "chunks/0.ts",
                "#EXT-X-ENDLIST",
            ].join("\n");

            stubFetch(() => new Response(mediaPlaylist, { status: 200 }));
            expect(
                yield* Effect.flip(estimateGenericHls("https://cdn.example.com/stream/index.m3u8")),
            ).toMatchObject({ name: "MediaEstimateError", code: "no_formats" });

            stubFetch(() => new Response("#EXTM3U\n", { status: 200 }));
            expect(
                yield* Effect.flip(estimateGenericHls("https://cdn.example.com/empty.m3u8")),
            ).toMatchObject({ name: "MediaEstimateError", code: "no_formats" });
        }),
    );

    test(
        "sizes #EXT-X-BYTERANGE VODs exactly from playlist byte ranges without probing segments",
        effectTest(function* () {
            const master = [
                "#EXTM3U",
                "#EXT-X-STREAM-INF:BANDWIDTH=10000000,AVERAGE-BANDWIDTH=10000000,RESOLUTION=1920x1080",
                "1080.m3u8",
                "#EXT-X-STREAM-INF:BANDWIDTH=5000000,AVERAGE-BANDWIDTH=3000000,RESOLUTION=1280x720",
                "720.m3u8",
            ].join("\n");

            const requestedUrls: string[] = [];
            stubFetch((input) => {
                const url = input.toString();
                requestedUrls.push(url);
                if (url === "https://cdn.example.com/br/master.m3u8") {
                    return new Response(master, { status: 200 });
                }
                if (url === "https://cdn.example.com/br/1080.m3u8") {
                    return new Response(makeByteRangeVod(1000, [500_000, 600_000]), {
                        status: 200,
                    });
                }
                if (url === "https://cdn.example.com/br/720.m3u8") {
                    return new Response(makeByteRangeVod(800, [200_000, 300_000]), { status: 200 });
                }
                return new Response("Unexpected probe", { status: 500 });
            });

            const estimate = yield* estimateGenericHls("https://cdn.example.com/br/master.m3u8");

            expect(requestedUrls).toEqual([
                "https://cdn.example.com/br/master.m3u8",
                "https://cdn.example.com/br/1080.m3u8",
                "https://cdn.example.com/br/720.m3u8",
            ]);
            expect(estimate).toEqual({
                platform: "generic",
                contentType: "vod",
                durationSeconds: 10,
                formats: [
                    {
                        kind: "vod",
                        resolution: 1080,
                        sizeBytes: 1_101_000,
                        sizePerSecondBytes: 110_100,
                    },
                    {
                        kind: "vod",
                        resolution: 720,
                        sizeBytes: 500_800,
                        sizePerSecondBytes: 50_080,
                    },
                ],
            });
        }),
    );

    test(
        "probes all segments for short VODs (even below 4s total) and handles partial or total probe failures",
        effectTest(function* () {
            const master = [
                "#EXTM3U",
                "#EXT-X-STREAM-INF:BANDWIDTH=8000000,AVERAGE-BANDWIDTH=8000000,RESOLUTION=1280x720",
                "720.m3u8",
            ].join("\n");

            const ultraShortVod = [
                "#EXTM3U",
                "#EXT-X-PLAYLIST-TYPE:VOD",
                "#EXTINF:1.5,",
                "s0.ts",
                "#EXTINF:1.5,",
                "s1.ts",
                "#EXT-X-ENDLIST",
            ].join("\n");

            const probeCredentials: Array<RequestCredentials | undefined> = [];
            stubFetch((input, init) => {
                const url = input.toString();
                if (url === "https://cdn.example.com/short/master.m3u8") {
                    return new Response(master, { status: 200 });
                }
                if (url === "https://cdn.example.com/short/720.m3u8") {
                    return new Response(ultraShortVod, { status: 200 });
                }
                probeCredentials.push(init?.credentials);
                if (url.endsWith("s0.ts")) {
                    return new Response(null, {
                        status: 206,
                        headers: { "content-range": "bytes 0-0/120000" },
                    });
                }
                if (url.endsWith("s1.ts")) {
                    return new Response(null, {
                        status: 206,
                        headers: { "content-range": "bytes 0-0/180000" },
                    });
                }
                return new Response("Not found", { status: 404 });
            });

            const exactEstimate = yield* estimateGenericHls(
                "https://cdn.example.com/short/master.m3u8",
            );
            expect(probeCredentials).toEqual(["include", "include"]);
            expect(exactEstimate).toEqual({
                platform: "generic",
                contentType: "vod",
                durationSeconds: 3,
                formats: [
                    {
                        kind: "vod",
                        resolution: 720,
                        sizeBytes: 300_000,
                        sizePerSecondBytes: 100_000,
                    },
                ],
            });

            const partialVod = [
                "#EXTM3U",
                "#EXT-X-PLAYLIST-TYPE:VOD",
                "#EXTINF:4.0,",
                "p0.ts",
                "#EXTINF:4.0,",
                "p1.ts",
                "#EXTINF:4.0,",
                "p2.ts",
                "#EXT-X-ENDLIST",
            ].join("\n");

            stubFetch((input) => {
                const url = input.toString();
                if (url === "https://cdn.example.com/short/master.m3u8") {
                    return new Response(master, { status: 200 });
                }
                if (url === "https://cdn.example.com/short/720.m3u8") {
                    return new Response(partialVod, { status: 200 });
                }
                if (url.endsWith("p0.ts")) {
                    return new Response(null, {
                        status: 206,
                        headers: { "content-range": "bytes 0-0/400000" },
                    });
                }
                if (url.endsWith("p1.ts")) {
                    return new Response(null, {
                        status: 206,
                        headers: { "content-range": "bytes 0-0/600000" },
                    });
                }
                return new Response("Gone", { status: 410 });
            });

            const partialEstimate = yield* estimateGenericHls(
                "https://cdn.example.com/short/master.m3u8",
            );
            expect(partialEstimate).toEqual({
                platform: "generic",
                contentType: "vod",
                durationSeconds: 12,
                formats: [
                    {
                        kind: "vod",
                        resolution: 720,
                        sizeBytes: 1_500_000,
                        sizePerSecondBytes: 125_000,
                    },
                ],
            });
        }),
    );

    test(
        "honest long multi-variant VODs use trusted AVERAGE-BANDWIDTH and skip secondary media fetches",
        effectTest(function* () {
            const master = [
                "#EXTM3U",
                "#EXT-X-STREAM-INF:BANDWIDTH=6000000,AVERAGE-BANDWIDTH=4000000,RESOLUTION=1920x1080",
                "1080.m3u8",
                "#EXT-X-STREAM-INF:BANDWIDTH=3000000,AVERAGE-BANDWIDTH=2000000,RESOLUTION=1280x720",
                "720.m3u8",
            ].join("\n");

            const longVod = [
                "#EXTM3U",
                "#EXT-X-PLAYLIST-TYPE:VOD",
                ...Array.from({ length: 20 }, (_, i) => `#EXTINF:5.0,\nseg${i}.ts`),
                "#EXT-X-ENDLIST",
            ].join("\n");

            const requestedUrls: string[] = [];
            stubFetch((input) => {
                const url = input.toString();
                requestedUrls.push(url);
                if (url === "https://cdn.example.com/honest/master.m3u8") {
                    return new Response(master, { status: 200 });
                }
                if (url === "https://cdn.example.com/honest/1080.m3u8") {
                    return new Response(longVod, { status: 200 });
                }
                return new Response("Should not fetch", { status: 500 });
            });

            const estimate = yield* estimateGenericHls(
                "https://cdn.example.com/honest/master.m3u8",
            );

            expect(requestedUrls).toEqual([
                "https://cdn.example.com/honest/master.m3u8",
                "https://cdn.example.com/honest/1080.m3u8",
            ]);
            expect(estimate).toEqual({
                platform: "generic",
                contentType: "vod",
                durationSeconds: 100,
                formats: [
                    {
                        kind: "vod",
                        resolution: 1080,
                        sizeBytes: 50_000_000,
                        sizePerSecondBytes: 500_000,
                    },
                    {
                        kind: "vod",
                        resolution: 720,
                        sizeBytes: 25_000_000,
                        sizePerSecondBytes: 250_000,
                    },
                ],
            });
        }),
    );

    test(
        "samples interior segments for long VODs when BANDWIDTH === AVERAGE-BANDWIDTH and falls back if secondary playlist fails",
        effectTest(function* () {
            const master = [
                "#EXTM3U",
                "#EXT-X-STREAM-INF:BANDWIDTH=12000000,AVERAGE-BANDWIDTH=12000000,RESOLUTION=1920x1080",
                "1080.m3u8",
                "#EXT-X-STREAM-INF:BANDWIDTH=4000000,AVERAGE-BANDWIDTH=4000000,RESOLUTION=1280x720",
                "720.m3u8",
                "#EXT-X-STREAM-INF:BANDWIDTH=2000000,AVERAGE-BANDWIDTH=1600000,RESOLUTION=854x480",
                "480.m3u8",
            ].join("\n");

            const probedUrls: string[] = [];
            const probeCredentials: Array<RequestCredentials | undefined> = [];
            const fetchedPlaylists: string[] = [];

            stubFetch((input, init) => {
                const url = input.toString();
                if (url === "https://cdn.example.com/vidara/master.m3u8") {
                    return new Response(master, { status: 200 });
                }
                if (url === "https://cdn.example.com/vidara/1080.m3u8") {
                    fetchedPlaylists.push(url);
                    return new Response(makeLongVod("1080"), { status: 200 });
                }
                if (url === "https://cdn.example.com/vidara/720.m3u8") {
                    fetchedPlaylists.push(url);
                    return new Response("Unavailable", { status: 404 });
                }
                if (url === "https://cdn.example.com/vidara/480.m3u8") {
                    fetchedPlaylists.push(url);
                    return new Response(makeLongVod("480"), { status: 200 });
                }
                if (url.includes("/vidara/1080-")) {
                    probedUrls.push(url);
                    probeCredentials.push(init?.credentials);
                    return new Response(null, {
                        status: 206,
                        headers: { "content-range": "bytes 0-0/1250000" },
                    });
                }
                return new Response("Not found", { status: 404 });
            });

            const estimate = yield* estimateGenericHls(
                "https://cdn.example.com/vidara/master.m3u8",
            );

            expect(fetchedPlaylists).toEqual([
                "https://cdn.example.com/vidara/1080.m3u8",
                "https://cdn.example.com/vidara/720.m3u8",
            ]);
            expect(probedUrls).toHaveLength(8);
            expect(probedUrls).not.toContain("https://cdn.example.com/vidara/1080-0.ts");
            expect(probedUrls).not.toContain("https://cdn.example.com/vidara/1080-19.ts");
            expect(probeCredentials.every((c) => c === "include")).toBe(true);

            expect(estimate).toEqual({
                platform: "generic",
                contentType: "vod",
                durationSeconds: 100,
                formats: [
                    {
                        kind: "vod",
                        resolution: 1080,
                        sizeBytes: 25_000_000,
                        sizePerSecondBytes: 250_000,
                    },
                    {
                        kind: "vod",
                        resolution: 720,
                        sizeBytes: 50_000_000,
                        sizePerSecondBytes: 500_000,
                    },
                    {
                        kind: "vod",
                        resolution: 480,
                        sizeBytes: 20_000_000,
                        sizePerSecondBytes: 200_000,
                    },
                ],
            });

            stubFetch((input) => {
                const url = input.toString();
                if (url === "https://cdn.example.com/vidara/master.m3u8") {
                    return new Response(master, { status: 200 });
                }
                if (url === "https://cdn.example.com/vidara/1080.m3u8") {
                    return new Response(makeLongVod("1080"), { status: 200 });
                }
                if (url === "https://cdn.example.com/vidara/720.m3u8") {
                    return new Response(makeLongVod("720"), { status: 200 });
                }
                return new Response("Forbidden", { status: 403 });
            });

            const fallbackEstimate = yield* estimateGenericHls(
                "https://cdn.example.com/vidara/master.m3u8",
            );
            expect(fallbackEstimate.formats).toEqual([
                {
                    kind: "vod",
                    resolution: 1080,
                    sizeBytes: 150_000_000,
                    sizePerSecondBytes: 1_500_000,
                },
                {
                    kind: "vod",
                    resolution: 720,
                    sizeBytes: 50_000_000,
                    sizePerSecondBytes: 500_000,
                },
                {
                    kind: "vod",
                    resolution: 480,
                    sizeBytes: 20_000_000,
                    sizePerSecondBytes: 200_000,
                },
            ]);
        }),
    );
});
