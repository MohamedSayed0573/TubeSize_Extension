import { describe, expect, test } from "bun:test";

import {
    computeSampledBytesPerSecond,
    parseMasterVariants,
    summarizeMediaPlaylist,
} from "@/entrypoints/background/media/hlsParser";

describe("hlsParser", () => {
    test("parseMasterVariants deduplicates by resolution keeping highest bandwidth and resolves relative URLs", () => {
        const m3u8 = [
            "#EXTM3U",
            "#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720",
            "low/720.m3u8",
            "#EXT-X-STREAM-INF:BANDWIDTH=3500000,AVERAGE-BANDWIDTH=3200000,RESOLUTION=1280x720",
            "high/720.m3u8",
            "#EXT-X-STREAM-INF:BANDWIDTH=128000",
            "audio.m3u8",
        ].join("\n");

        const result = parseMasterVariants(m3u8, "https://cdn.example.com/live/master.m3u8", {
            requireResolution: false,
        });

        expect(result.hasPlaylists).toBe(true);
        expect(result.variants).toEqual([
            {
                resolution: 720,
                bandwidth: 3_200_000,
                url: "https://cdn.example.com/live/high/720.m3u8",
            },
        ]);
    });

    test("summarizeMediaPlaylist computes VOD duration, ad interruption, and capped live segments", () => {
        const vodM3u8 = [
            "#EXTM3U",
            "#EXT-X-PLAYLIST-TYPE:VOD",
            "#EXTINF:4.5,live",
            "seg1.ts",
            "#EXTINF:5.5,live",
            "seg2.ts",
            "#EXT-X-ENDLIST",
        ].join("\n");

        const summary = summarizeMediaPlaylist(vodM3u8, "https://cdn.example.com/v/index.m3u8", 1);

        expect(summary.isVod).toBe(true);
        expect(summary.durationSeconds).toBe(10);
        expect(summary.hasAdInterruption).toBe(true);
        expect(summary.liveSegments).toEqual([
            { duration: 4.5, url: "https://cdn.example.com/v/seg1.ts" },
        ]);
    });

    test("computeSampledBytesPerSecond enforces minimum sampled duration and ignores invalid sizes", () => {
        expect(
            computeSampledBytesPerSecond([
                { duration: 2, size: 100_000 },
                { duration: 1, size: 50_000 },
            ]),
        ).toBe(0);

        expect(
            computeSampledBytesPerSecond([
                { duration: 2, size: undefined },
                { duration: 2, size: 200_000 },
                { duration: 3, size: 300_000 },
            ]),
        ).toBe(100_000);
    });
});
