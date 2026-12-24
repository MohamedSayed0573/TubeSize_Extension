import { describe, expect, test } from "bun:test";

import { Effect } from "effect";

import { estimateGenericHls, toVodFormats } from "@/entrypoints/background/media/hls";

import { effectTest } from "../../effectTest";
import { stubFetch } from "../../fetchStub";

describe("toVodFormats", () => {
    test("computes rounded total VOD byte sizes from live HLS rates and duration", () => {
        expect(
            toVodFormats(
                [
                    { kind: "live", resolution: 1080, sizePerSecondBytes: 500_000.4 },
                    { kind: "live", resolution: 720, sizePerSecondBytes: 250_000 },
                ],
                300,
            ),
        ).toEqual([
            {
                kind: "vod",
                resolution: 1080,
                sizeBytes: 150_000_120,
                sizePerSecondBytes: 500_000.4,
            },
            {
                kind: "vod",
                resolution: 720,
                sizeBytes: 75_000_000,
                sizePerSecondBytes: 250_000,
            },
        ]);
    });
});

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

            expect(seenCredentials).toEqual(["include", "include"]);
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
});
