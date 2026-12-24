import { describe, expect, test } from "bun:test";

import { MediaEstimateError } from "@shared/domain/mediaEstimateError";
import { Effect } from "effect";

import { resolveHlsStreams } from "@/entrypoints/background/media/hls";

import { effectTest, runThroughWaits } from "../../effectTest";
import { stubFetch } from "../../fetchStub";
import { buildMasterM3u8, MASTER_URL } from "./helpers";

describe("resolveHlsStreams", () => {
    test(
        "computes bytes/sec from Master M3U8 BANDWIDTH without fetching media playlists by default",
        effectTest(function* () {
            const requestedUrls: string[] = [];
            const master = buildMasterM3u8([
                { height: 480, bandwidth: 1_600_000, uri: "https://cdn.example.com/480p.m3u8" },
                { height: 1080, bandwidth: 6_400_000, uri: "https://cdn.example.com/1080p.m3u8" },
                { bandwidth: 128_000, uri: "https://cdn.example.com/audio-only.m3u8" },
            ]);

            stubFetch((input) => {
                requestedUrls.push(input.toString());
                return new Response(master, { status: 200 });
            });

            const streams = yield* resolveHlsStreams(MASTER_URL);

            expect(streams).toEqual([
                { kind: "live", resolution: 1080, sizePerSecondBytes: 800_000 },
                { kind: "live", resolution: 480, sizePerSecondBytes: 200_000 },
            ]);
            expect(requestedUrls).toEqual([MASTER_URL]);
        }),
    );

    test(
        "returns an empty array when master M3U8 has only audio-only variants",
        effectTest(function* () {
            const master = buildMasterM3u8([
                { bandwidth: 974_418, uri: "https://cdn.example.com/audio-only.m3u8" },
            ]);

            stubFetch(() => new Response(master, { status: 200 }));
            const streams = yield* resolveHlsStreams(MASTER_URL);

            expect(streams).toEqual([]);
        }),
    );

    test(
        "throws classified MediaEstimateError when master M3U8 fails or contains no playlists",
        effectTest(function* () {
            stubFetch(() => new Response("Forbidden", { status: 403 }));
            expect(yield* Effect.flip(resolveHlsStreams(MASTER_URL))).toMatchObject({
                name: "MediaEstimateError",
                code: "restricted_content",
                message: expect.stringContaining("Error fetching master M3U8"),
            });

            stubFetch(() => new Response("Not Found", { status: 404 }));
            expect(yield* Effect.flip(resolveHlsStreams(MASTER_URL))).toMatchObject({
                name: "MediaEstimateError",
                code: "unavailable",
            });

            stubFetch(() => new Response("Not Found", { status: 404 }));
            expect(
                yield* Effect.flip(
                    resolveHlsStreams(MASTER_URL, { notFoundCode: "stream_offline" }),
                ),
            ).toMatchObject({
                name: "MediaEstimateError",
                code: "stream_offline",
            });

            stubFetch(() => new Response("Service Unavailable", { status: 503 }));
            expect(
                yield* Effect.flip(runThroughWaits(resolveHlsStreams(MASTER_URL))),
            ).toMatchObject({
                name: "MediaEstimateError",
                code: "network_error",
            });

            stubFetch(() => new Response("#EXTM3U\n", { status: 200 }));
            expect(yield* Effect.flip(resolveHlsStreams(MASTER_URL))).toEqual(
                new MediaEstimateError("no_formats", "No playlists found in master M3U8"),
            );

            stubFetch(
                () =>
                    new Response(
                        new ReadableStream({
                            start(controller) {
                                controller.error(new TypeError("Body stream interrupted"));
                            },
                        }),
                        { status: 200 },
                    ),
            );
            expect(yield* Effect.flip(resolveHlsStreams(MASTER_URL))).toMatchObject({
                name: "MediaEstimateError",
                code: "network_error",
            });
        }),
    );

    test(
        "prefers AVERAGE-BANDWIDTH, deduplicates resolutions, resolves relative variant and segment URIs, and rejects oversized manifests",
        effectTest(function* () {
            const master = [
                "#EXTM3U",
                "#EXT-X-VERSION:4",
                "#EXT-X-STREAM-INF:BANDWIDTH=6000000,AVERAGE-BANDWIDTH=4000000,RESOLUTION=1920x1080",
                "variants/1080p-low.m3u8",
                "#EXT-X-STREAM-INF:BANDWIDTH=8000000,AVERAGE-BANDWIDTH=4800000,RESOLUTION=1920x1080",
                "variants/1080p-high.m3u8",
                "#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720",
                "variants/720p.m3u8",
            ].join("\n");
            const relativeMedia = [
                "#EXTM3U",
                "#EXT-X-VERSION:3",
                "#EXT-X-TARGETDURATION:2",
                "#EXTINF:2,live",
                "chunks/seg-0.ts",
                "#EXTINF:2,live",
                "chunks/seg-1.ts",
                "#EXTINF:2,live",
                "chunks/seg-2.ts",
                "#EXTINF:2,live",
                "chunks/seg-3.ts",
            ].join("\n");

            stubFetch(() => new Response(master, { status: 200 }));
            const bandwidthOnly = yield* resolveHlsStreams(
                "https://cdn.example.com/hls/master.m3u8",
            );
            expect(bandwidthOnly).toEqual([
                { kind: "live", resolution: 1080, sizePerSecondBytes: 600_000 },
                { kind: "live", resolution: 720, sizePerSecondBytes: 300_000 },
            ]);

            const probedUrls: string[] = [];
            stubFetch((input) => {
                const url = input.toString();
                if (url === "https://cdn.example.com/hls/master.m3u8") {
                    return new Response(master, { status: 200 });
                }
                if (
                    url === "https://cdn.example.com/hls/variants/1080p-high.m3u8" ||
                    url === "https://cdn.example.com/hls/variants/720p.m3u8"
                ) {
                    return new Response(relativeMedia, { status: 200 });
                }
                probedUrls.push(url);
                return new Response("x", {
                    status: 206,
                    headers: { "content-range": "bytes 0-0/1000000" },
                });
            });
            const sampled = yield* resolveHlsStreams("https://cdn.example.com/hls/master.m3u8", {
                sampleSegments: true,
            });
            expect(sampled).toEqual([
                { kind: "live", resolution: 1080, sizePerSecondBytes: 500_000 },
                { kind: "live", resolution: 720, sizePerSecondBytes: 500_000 },
            ]);
            expect(probedUrls).toContain("https://cdn.example.com/hls/variants/chunks/seg-0.ts");

            stubFetch(
                () =>
                    new Response("", {
                        status: 200,
                        headers: { "content-length": String(3 * 1024 * 1024) },
                    }),
            );
            expect(yield* Effect.flip(resolveHlsStreams(MASTER_URL))).toMatchObject({
                name: "MediaEstimateError",
                code: "no_formats",
            });
        }),
    );
});
