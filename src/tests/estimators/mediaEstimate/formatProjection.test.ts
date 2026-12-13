import { describe, expect, test } from "bun:test";

import type { LiveMediaEstimate, VodMediaEstimate } from "@app-types/platforms.types";
import {
    HOVER_PREVIEW_RESOLUTIONS,
    projectEstimateFormats,
    selectHoverPreviewFormats,
} from "@shared/domain/mediaEstimate";

import {
    SAMPLE_KICK_LIVE,
    SAMPLE_KICK_VOD,
    SAMPLE_TWITCH_LIVE,
    SAMPLE_TWITCH_VOD,
    SAMPLE_YOUTUBE_LIVE,
    SAMPLE_YOUTUBE_VOD,
} from "./helpers";

describe("projectEstimateFormats", () => {
    test("includes audio by default, uses audio bytesPerSecond, and toggles off when includeAudio is false", () => {
        const [vodWithAudio] = projectEstimateFormats(SAMPLE_YOUTUBE_VOD);
        expect(vodWithAudio).toMatchObject({
            kind: "vod",
            key: 248,
            resolution: 1080,
            sizeBytes: 10_500_000,
            sizePerSecondBytes: 83_833,
        });

        const [vodVideoOnly] = projectEstimateFormats(SAMPLE_YOUTUBE_VOD, {
            includeAudio: false,
        });
        expect(vodVideoOnly).toMatchObject({
            kind: "vod",
            sizeBytes: 10_000_000,
            sizePerSecondBytes: 83_333,
        });

        const [liveWithAudio] = projectEstimateFormats(SAMPLE_YOUTUBE_LIVE);
        expect(liveWithAudio).toMatchObject({
            kind: "live",
            key: 303,
            sizePerSecondBytes: 2000,
        });

        const [liveVideoOnly] = projectEstimateFormats(SAMPLE_YOUTUBE_LIVE, {
            includeAudio: false,
        });
        expect(liveVideoOnly).toMatchObject({
            kind: "live",
            sizePerSecondBytes: 1000,
        });
    });

    test("sets hideRate on Shorts VODs and leaves muxed or audio-less estimates unchanged", () => {
        const [shorts] = projectEstimateFormats({
            ...SAMPLE_YOUTUBE_VOD,
            audio: undefined,
            isShorts: true,
        });
        expect(shorts).toMatchObject({
            kind: "vod",
            key: 248,
            resolution: 1080,
            sizeBytes: 10_000_000,
            sizePerSecondBytes: 83_333,
            hideRate: true,
        });

        const withoutAudio = { ...SAMPLE_YOUTUBE_VOD, audio: undefined };
        expect(projectEstimateFormats(withoutAudio, { includeAudio: true })).toEqual(
            projectEstimateFormats(withoutAudio, { includeAudio: false }),
        );

        expect(projectEstimateFormats(SAMPLE_TWITCH_VOD)).toEqual([
            {
                kind: "vod",
                key: 1080,
                resolution: 1080,
                sizeBytes: 150_000_000,
                sizePerSecondBytes: 500_000,
            },
        ]);
        expect(projectEstimateFormats(SAMPLE_TWITCH_LIVE)).toEqual([
            {
                kind: "live",
                key: 1080,
                resolution: 1080,
                sizePerSecondBytes: 600_000,
            },
        ]);
        expect(projectEstimateFormats(SAMPLE_KICK_VOD)).toEqual([
            {
                kind: "vod",
                key: 1080,
                resolution: 1080,
                sizeBytes: 330_000_000,
                sizePerSecondBytes: 550_000,
            },
        ]);
        expect(projectEstimateFormats(SAMPLE_KICK_LIVE)).toEqual([
            {
                kind: "live",
                key: 1080,
                resolution: 1080,
                sizePerSecondBytes: 650_000,
            },
        ]);
    });

    test("sets hideRate on VODs shorter than 60 seconds and keeps it off at 60 seconds or longer", () => {
        const [shortVod] = projectEstimateFormats({
            ...SAMPLE_YOUTUBE_VOD,
            durationSeconds: 59,
        });
        expect(shortVod?.hideRate).toBe(true);

        const [exactMinuteVod] = projectEstimateFormats({
            ...SAMPLE_YOUTUBE_VOD,
            durationSeconds: 60,
        });
        expect(exactMinuteVod?.hideRate).toBeUndefined();

        const [shortTwitchClip] = projectEstimateFormats({
            ...SAMPLE_TWITCH_VOD,
            durationSeconds: 30,
        });
        expect(shortTwitchClip?.hideRate).toBe(true);
    });
});

describe("selectHoverPreviewFormats", () => {
    const FOUR_K_VOD: VodMediaEstimate = {
        ...SAMPLE_YOUTUBE_VOD,
        formats: [2160, 1440, 1080, 720, 480, 360, 240, 144].map((resolution, idx) => ({
            kind: "vod" as const,
            formatId: 300 + idx,
            resolution,
            sizeBytes: resolution * 10_000,
            sizePerSecondBytes: resolution * 100,
            codec: "vp9",
            fps: 30,
        })),
    };

    test("picks [1080, 720, 480, 360] in descending order from a 4K VOD", () => {
        const selected = selectHoverPreviewFormats(FOUR_K_VOD);
        expect(selected.map((format) => format.resolution)).toEqual([...HOVER_PREVIEW_RESOLUTIONS]);
        expect(selected[0]).toMatchObject({
            kind: "vod",
            resolution: 1080,
            sizeBytes: 1080 * 10_000 + 500_000,
            sizePerSecondBytes: 1080 * 100 + 500,
        });
    });

    test("picks the matching subset in descending order when only partial target resolutions exist", () => {
        const partialEstimate: VodMediaEstimate = {
            ...SAMPLE_YOUTUBE_VOD,
            formats: [360, 1440, 720, 144].map((resolution) => ({
                kind: "vod" as const,
                resolution,
                sizeBytes: resolution * 10_000,
                sizePerSecondBytes: resolution * 100,
            })),
        };

        const selected = selectHoverPreviewFormats(partialEstimate);
        expect(selected.map((format) => format.resolution)).toEqual([720, 360]);
    });

    test("falls back to the first up-to-4 projected formats when none of the target resolutions exist", () => {
        const lowResEstimate: VodMediaEstimate = {
            ...SAMPLE_YOUTUBE_VOD,
            formats: [240, 144].map((resolution) => ({
                kind: "vod" as const,
                resolution,
                sizeBytes: resolution * 10_000,
                sizePerSecondBytes: resolution * 100,
            })),
        };
        expect(
            selectHoverPreviewFormats(lowResEstimate).map((format) => format.resolution),
        ).toEqual([240, 144]);

        const manyNonStandardEstimate: VodMediaEstimate = {
            ...SAMPLE_YOUTUBE_VOD,
            formats: [2160, 1440, 240, 144, 90].map((resolution) => ({
                kind: "vod" as const,
                resolution,
                sizeBytes: resolution * 10_000,
                sizePerSecondBytes: resolution * 100,
            })),
        };
        expect(
            selectHoverPreviewFormats(manyNonStandardEstimate).map((format) => format.resolution),
        ).toEqual([2160, 1440, 240, 144]);
    });

    test("projects live stream formats and includes audio for hover previews", () => {
        const liveEstimate: LiveMediaEstimate = {
            ...SAMPLE_YOUTUBE_LIVE,
            formats: [1440, 1080, 720, 480, 360, 240].map((resolution, idx) => ({
                kind: "live" as const,
                formatId: 400 + idx,
                resolution,
                sizePerSecondBytes: resolution * 10,
                codec: "vp9",
                fps: 60,
            })),
        };

        const liveWithAudio = selectHoverPreviewFormats(liveEstimate);
        expect(liveWithAudio.map((format) => format.resolution)).toEqual([1080, 720, 480, 360]);
        expect(liveWithAudio[0]).toMatchObject({
            kind: "live",
            resolution: 1080,
            sizePerSecondBytes: 10_800 + 1000,
        });
    });
});
