import { describe, expect, test } from "bun:test";

import type { MediaEstimateErrorCode } from "@shared/domain/mediaEstimateError";
import { Effect } from "effect";

import { resolveHlsStreams } from "@/entrypoints/background/media/hls";

import { effectTest } from "../../effectTest";
import { stubFetch } from "../../fetchStub";
import { buildMasterM3u8, buildMediaPlaylist, MASTER_URL } from "./helpers";

describe("resolveHlsStreams", () => {
    test(
        "computes bytes/sec from Master M3U8 BANDWIDTH without fetching media playlists by default",
        effectTest(function* () {
            const master = buildMasterM3u8([
                { height: 480, bandwidth: 1_600_000, uri: "https://cdn.example.com/480p.m3u8" },
                { height: 1080, bandwidth: 6_400_000, uri: "https://cdn.example.com/1080p.m3u8" },
                { bandwidth: 128_000, uri: "https://cdn.example.com/audio-only.m3u8" },
            ]);
            const fetchSpy = stubFetch(() => new Response(master));

            expect(yield* resolveHlsStreams(MASTER_URL)).toEqual([
                { kind: "live", resolution: 1080, sizePerSecondBytes: 800_000 },
                { kind: "live", resolution: 480, sizePerSecondBytes: 200_000 },
            ]);
            expect(fetchSpy).toHaveBeenCalledTimes(1);
        }),
    );

    test(
        "returns an empty array when master M3U8 has only audio-only variants",
        effectTest(function* () {
            const master = buildMasterM3u8([
                { bandwidth: 974_418, uri: "https://cdn.example.com/audio-only.m3u8" },
            ]);
            stubFetch(() => new Response(master));

            expect(yield* resolveHlsStreams(MASTER_URL)).toEqual([]);
        }),
    );

    test.each<[string, MediaEstimateErrorCode, number, string]>([
        ["a forbidden playlist", "restricted_content", 403, ""],
        ["a missing playlist", "stream_offline", 404, ""],
        ["a playlist without variants", "no_formats", 200, "#EXTM3U\n"],
    ])(
        "classifies %s as %s",
        effectTest(function* (_case, code, status, body) {
            stubFetch(() => new Response(body, { status }));

            expect(
                yield* Effect.flip(
                    resolveHlsStreams(MASTER_URL, { notFoundCode: "stream_offline" }),
                ),
            ).toMatchObject({ code });
        }),
    );

    test(
        "resolves relative variant and segment URIs when sampling segments",
        effectTest(function* () {
            const master = buildMasterM3u8([
                { height: 720, bandwidth: 2_400_000, uri: "variants/720p.m3u8" },
            ]);
            const playlist = buildMediaPlaylist(
                [0, 1, 2, 3].map((index) => ({
                    duration: 2,
                    title: "live",
                    uri: `chunks/seg-${index}.ts`,
                })),
            );
            stubFetch((input) => {
                const url = input.toString();
                if (url === MASTER_URL) return new Response(master);
                if (url === "https://cdn.example.com/variants/720p.m3u8") {
                    return new Response(playlist);
                }
                if (url.startsWith("https://cdn.example.com/variants/chunks/seg-")) {
                    return new Response("x", {
                        status: 206,
                        headers: { "content-range": "bytes 0-0/1000000" },
                    });
                }
                return new Response("Not found", { status: 404 });
            });

            expect(yield* resolveHlsStreams(MASTER_URL, { sampleSegments: true })).toEqual([
                { kind: "live", resolution: 720, sizePerSecondBytes: 500_000 },
            ]);
        }),
    );
});
