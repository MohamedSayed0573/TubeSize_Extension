import { describe, expect, test } from "bun:test";

import {
    computeSampledBytesPerSecond,
    type HlsBandwidthTrust,
    type HlsMediaSummary,
    type HlsVariant,
    parseMasterVariants,
    planVodSizing,
    SHORT_VOD_MAX_SEGMENTS,
    summarizeMediaPlaylist,
} from "@/entrypoints/background/media/hlsParser";

function makeSegments(count: number) {
    return Array.from({ length: count }, (_, idx) => ({
        duration: 4,
        url: `https://cdn.example.com/seg-${idx}.ts`,
    }));
}

function makeSummary(segmentCount: number, byteRangeTotalBytes?: number): HlsMediaSummary {
    return {
        isVod: true,
        durationSeconds: segmentCount * 4,
        hasAdInterruption: true,
        liveSegments: [],
        segments: makeSegments(segmentCount),
        ...(byteRangeTotalBytes !== undefined ? { byteRangeTotalBytes } : {}),
    };
}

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
                bandwidthTrust: "trusted-average",
                url: "https://cdn.example.com/live/high/720.m3u8",
            },
        ]);
    });

    test("parseMasterVariants classifies bandwidthTrust across AVERAGE-BANDWIDTH and BANDWIDTH combinations", () => {
        const m3u8 = [
            "#EXTM3U",
            "#EXT-X-STREAM-INF:BANDWIDTH=8000000,AVERAGE-BANDWIDTH=5000000,RESOLUTION=1920x1080",
            "1080.m3u8",
            "#EXT-X-STREAM-INF:BANDWIDTH=4000000,AVERAGE-BANDWIDTH=4000000,RESOLUTION=1280x720",
            "720-equal.m3u8",
            "#EXT-X-STREAM-INF:BANDWIDTH=2000000,AVERAGE-BANDWIDTH=2500000,RESOLUTION=854x480",
            "480-higher-avg.m3u8",
            "#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=640x360",
            "360-no-avg.m3u8",
            "#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=600000,RESOLUTION=426x240",
            "240-avg-only.m3u8",
        ].join("\n");

        const result = parseMasterVariants(m3u8, "https://cdn.example.com/master.m3u8", {
            requireResolution: false,
        });

        const expectedByResolution: Record<
            number,
            { bandwidth: number; bandwidthTrust: HlsBandwidthTrust }
        > = {
            1080: { bandwidth: 5_000_000, bandwidthTrust: "trusted-average" },
            720: { bandwidth: 4_000_000, bandwidthTrust: "unverified" },
            480: { bandwidth: 2_500_000, bandwidthTrust: "unverified" },
            360: { bandwidth: 1_200_000, bandwidthTrust: "unverified" },
            240: { bandwidth: 600_000, bandwidthTrust: "trusted-average" },
        };
        expect(
            Object.fromEntries(
                result.variants.map((v) => [
                    v.resolution,
                    { bandwidth: v.bandwidth, bandwidthTrust: v.bandwidthTrust },
                ]),
            ),
        ).toEqual(expectedByResolution);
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
        expect(summary.segments).toEqual([
            { duration: 4.5, url: "https://cdn.example.com/v/seg1.ts" },
            { duration: 5.5, url: "https://cdn.example.com/v/seg2.ts" },
        ]);
        expect(summary.byteRangeTotalBytes).toBeUndefined();
    });

    test("summarizeMediaPlaylist sums segment byte ranges and deduplicates EXT-X-MAP init ranges", () => {
        const byteRangeM3u8 = [
            "#EXTM3U",
            "#EXT-X-VERSION:7",
            "#EXT-X-PLAYLIST-TYPE:VOD",
            '#EXT-X-MAP:URI="init.mp4",BYTERANGE="720@0"',
            "#EXTINF:6.0,",
            "#EXT-X-BYTERANGE:100000@720",
            "media.mp4",
            "#EXTINF:6.0,",
            "#EXT-X-BYTERANGE:150000",
            "media.mp4",
            '#EXT-X-MAP:URI="./init.mp4",BYTERANGE="720@0"',
            "#EXTINF:6.0,",
            "#EXT-X-BYTERANGE:200000@250720",
            "media.mp4",
            '#EXT-X-MAP:URI="init.mp4",BYTERANGE="800@500000"',
            "#EXTINF:6.0,",
            "#EXT-X-BYTERANGE:250000@500800",
            "media.mp4",
            "#EXT-X-ENDLIST",
        ].join("\n");

        const summary = summarizeMediaPlaylist(
            byteRangeM3u8,
            "https://cdn.example.com/vod/720p/index.m3u8",
            10,
        );

        expect(summary.byteRangeTotalBytes).toBe(720 + 800 + 100_000 + 150_000 + 200_000 + 250_000);

        const mapWithoutRangeM3u8 = [
            "#EXTM3U",
            '#EXT-X-MAP:URI="init.mp4"',
            "#EXTINF:4.0,",
            "#EXT-X-BYTERANGE:50000@0",
            "seg0.m4s",
            "#EXTINF:4.0,",
            "#EXT-X-BYTERANGE:60000@50000",
            "seg0.m4s",
            "#EXT-X-ENDLIST",
        ].join("\n");
        expect(
            summarizeMediaPlaylist(
                mapWithoutRangeM3u8,
                "https://cdn.example.com/vod/index.m3u8",
                10,
            ).byteRangeTotalBytes,
        ).toBe(110_000);

        const mixedM3u8 = [
            "#EXTM3U",
            "#EXTINF:4.0,",
            "#EXT-X-BYTERANGE:50000@0",
            "seg0.m4s",
            "#EXTINF:4.0,",
            "seg1.m4s",
            "#EXT-X-ENDLIST",
        ].join("\n");
        expect(
            summarizeMediaPlaylist(mixedM3u8, "https://cdn.example.com/vod/index.m3u8", 10)
                .byteRangeTotalBytes,
        ).toBeUndefined();

        expect(
            summarizeMediaPlaylist("#EXTM3U\n#EXT-X-ENDLIST", "https://cdn.example.com/e.m3u8", 10)
                .byteRangeTotalBytes,
        ).toBeUndefined();
    });

    test("planVodSizing selects across all 4 tiers and falls back cleanly on empty segments", () => {
        const trustedVariant: HlsVariant = {
            resolution: 1080,
            bandwidth: 4_000_000,
            bandwidthTrust: "trusted-average",
            url: "https://cdn.example.com/1080.m3u8",
        };
        const unverifiedVariant: HlsVariant = {
            resolution: 1080,
            bandwidth: 4_000_000,
            bandwidthTrust: "unverified",
            url: "https://cdn.example.com/1080.m3u8",
        };

        expect(planVodSizing(trustedVariant, makeSummary(5, 987_654))).toEqual({
            kind: "exact-byterange",
            sizeBytes: 987_654,
        });

        const shortSummary = makeSummary(SHORT_VOD_MAX_SEGMENTS);
        expect(planVodSizing(trustedVariant, shortSummary)).toEqual({
            kind: "probe-all",
            segments: shortSummary.segments,
        });

        const longSummary = makeSummary(20);
        expect(planVodSizing(trustedVariant, longSummary)).toEqual({
            kind: "manifest-bandwidth",
        });

        const sampledPlan = planVodSizing(unverifiedVariant, longSummary);
        expect(sampledPlan.kind).toBe("sample-segments");
        if (sampledPlan.kind === "sample-segments") {
            expect(sampledPlan.segments).toHaveLength(8);
            const urls = sampledPlan.segments.map((segment) => segment.url);
            expect(new Set(urls).size).toBe(8);
            expect(urls).not.toContain("https://cdn.example.com/seg-0.ts");
            expect(urls).not.toContain("https://cdn.example.com/seg-19.ts");
            expect(urls[0]).toBe("https://cdn.example.com/seg-1.ts");
            expect(urls[7]).toBe("https://cdn.example.com/seg-18.ts");
        }

        expect(planVodSizing(unverifiedVariant, makeSummary(0))).toEqual({
            kind: "manifest-bandwidth",
        });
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
