import { afterEach, describe, expect, test } from "bun:test";

import type { VodMediaEstimate } from "@app-types/platforms.types";
import type { EstimateMediaMessage } from "@app-types/types";
import { formatEstimateHeader, projectEstimateFormats } from "@shared/domain/mediaEstimate";
import { requestMediaEstimate, requestPageVideoEstimate } from "@shared/domain/mediaEstimateClient";
import { MediaEstimateError, type MediaEstimateErrorCode } from "@shared/domain/mediaEstimateError";

import { setLanguage } from "@/i18n/language";
import { onBackgroundMessage } from "@/messaging";

import {
    SAMPLE_KICK_LIVE,
    SAMPLE_KICK_VOD,
    SAMPLE_TWITCH_LIVE,
    SAMPLE_TWITCH_VOD,
    SAMPLE_YOUTUBE_LIVE,
    SAMPLE_YOUTUBE_VOD,
} from "./helpers";

const cleanups: Array<() => void> = [];

afterEach(async () => {
    while (cleanups.length > 0) cleanups.pop()?.();
    await setLanguage("en");
});

describe("requestMediaEstimate", () => {
    test("sends one estimateMedia RPC with normalized options across platforms", async () => {
        const received: EstimateMediaMessage[] = [];
        cleanups.push(
            onBackgroundMessage("estimateMedia", ({ data }) => {
                received.push(data);
                return { success: true, data: SAMPLE_YOUTUBE_VOD };
            }),
        );

        await requestMediaEstimate("https://www.youtube.com/watch?v=dQw4w9WgXcQ", {
            html: "<script>var ytInitialPlayerResponse = {};</script>",
        });
        await requestMediaEstimate("https://www.twitch.tv/shroud", {
            isFromPopup: false,
        });
        await requestMediaEstimate("https://kick.com/xqc/videos/vod-123");
        await requestMediaEstimate("https://kick.com/video/11111111-2222-3333-4444-555555555555");

        expect(received).toEqual([
            {
                kind: "platform",
                url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                isFromPopup: undefined,
                html: "<script>var ytInitialPlayerResponse = {};</script>",
                av1Supported: undefined,
            },
            {
                kind: "platform",
                url: "https://www.twitch.tv/shroud",
                isFromPopup: false,
                html: undefined,
                av1Supported: undefined,
            },
            {
                kind: "platform",
                url: "https://kick.com/xqc/videos/vod-123",
                isFromPopup: undefined,
                html: undefined,
                av1Supported: undefined,
            },
            {
                kind: "platform",
                url: "https://kick.com/video/11111111-2222-3333-4444-555555555555",
                isFromPopup: undefined,
                html: undefined,
                av1Supported: undefined,
            },
        ]);
    });

    test("rejects unsupported or non-media URLs and reconstructs structured MediaEstimateError from background responses", async () => {
        await expect(requestMediaEstimate("https://www.youtube.com/")).rejects.toEqual(
            new MediaEstimateError("unsupported_url", "Unsupported or non-media URL"),
        );
        await expect(requestMediaEstimate("https://www.twitch.tv/directory")).rejects.toEqual(
            new MediaEstimateError("unsupported_url", "Unsupported or non-media URL"),
        );
        await expect(requestMediaEstimate("https://kick.com/browse")).rejects.toEqual(
            new MediaEstimateError("unsupported_url", "Unsupported or non-media URL"),
        );

        const codes: MediaEstimateErrorCode[] = [
            "stream_offline",
            "sign_in_required",
            "members_only",
            "geo_blocked",
            "restricted_content",
            "unavailable",
            "rate_limited",
            "network_error",
            "no_formats",
            "unsupported_url",
            "unknown",
        ];

        for (const code of codes) {
            const unsubscribe = onBackgroundMessage("estimateMedia", () => ({
                success: false,
                message: `Failure: ${code}`,
                errorCode: code,
            }));
            try {
                await expect(
                    requestMediaEstimate("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
                ).rejects.toEqual(new MediaEstimateError(code, `Failure: ${code}`));
            } finally {
                unsubscribe();
            }
        }

        cleanups.push(
            onBackgroundMessage("estimateMedia", () => ({
                success: false,
                message: "Legacy untyped failure",
            })),
        );

        await expect(
            requestMediaEstimate("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
        ).rejects.toEqual(new MediaEstimateError("unknown", "Legacy untyped failure"));
    });
});

describe("formatEstimateHeader", () => {
    test("formats titles, localized fallbacks, and VOD durations across platforms", async () => {
        expect(formatEstimateHeader(SAMPLE_YOUTUBE_VOD)).toEqual({
            title: "Sample video",
            duration: "2m",
        });
        expect(formatEstimateHeader({ ...SAMPLE_YOUTUBE_VOD, title: "" })).toEqual({
            title: "YouTube Video",
            duration: "2m",
        });
        expect(formatEstimateHeader(SAMPLE_YOUTUBE_LIVE)).toEqual({
            title: "Think Planes",
            isLive: true,
        });
        expect(
            formatEstimateHeader({
                ...SAMPLE_YOUTUBE_LIVE,
                channelName: "",
                title: "",
            }),
        ).toEqual({
            title: "YouTube Live",
            isLive: true,
        });

        expect(formatEstimateHeader(SAMPLE_TWITCH_VOD)).toEqual({
            title: "Twitch Video",
            duration: "5m",
        });
        expect(formatEstimateHeader(SAMPLE_TWITCH_LIVE)).toEqual({
            title: "shroud",
            isLive: true,
        });

        expect(formatEstimateHeader(SAMPLE_KICK_VOD)).toEqual({
            title: "xqc",
            duration: "10m",
        });
        expect(formatEstimateHeader(SAMPLE_KICK_LIVE)).toEqual({
            title: "xqc",
            isLive: true,
        });

        await setLanguage("ar");
        expect(formatEstimateHeader(SAMPLE_TWITCH_VOD).title).toBe("فيديو Twitch");
        expect(
            formatEstimateHeader({
                ...SAMPLE_YOUTUBE_LIVE,
                channelName: "",
                title: "",
            }).title,
        ).toBe("بث YouTube مباشر");
        expect(
            formatEstimateHeader({
                platform: "generic",
                contentType: "vod",
                durationSeconds: 0,
                formats: [
                    {
                        kind: "vod",
                        resolution: 0,
                        sizeBytes: 1000,
                        sizePerSecondBytes: 0,
                    },
                ],
            }),
        ).toEqual({ title: "فيديو", duration: undefined });
    });

    test("uses a caller-provided site fallback title for untitled page videos", () => {
        const generic: VodMediaEstimate = {
            platform: "generic",
            contentType: "vod",
            durationSeconds: 0,
            formats: [
                {
                    kind: "vod",
                    resolution: 0,
                    sizeBytes: 5_000_000,
                    sizePerSecondBytes: 0,
                },
            ],
        };

        expect(formatEstimateHeader(generic, { fallbackTitle: "Facebook Video" })).toEqual({
            title: "Facebook Video",
            duration: undefined,
        });
        expect(
            formatEstimateHeader(
                { ...generic, title: "Reel caption" },
                { fallbackTitle: "Facebook Video" },
            ).title,
        ).toBe("Reel caption");
    });

    test("hides rate when generic VOD sizePerSecondBytes is zero and sends generic payload via requestPageVideoEstimate", async () => {
        const genericEstimate: VodMediaEstimate = {
            platform: "generic",
            contentType: "vod",
            durationSeconds: 0,
            formats: [
                {
                    kind: "vod",
                    resolution: 0,
                    sizeBytes: 5_000_000,
                    sizePerSecondBytes: 0,
                },
            ],
        };
        expect(projectEstimateFormats(genericEstimate)).toEqual([
            {
                kind: "vod",
                key: 0,
                resolution: 0,
                sizeBytes: 5_000_000,
                sizePerSecondBytes: 0,
                hideRate: true,
            },
        ]);

        const received: EstimateMediaMessage[] = [];
        cleanups.push(
            onBackgroundMessage("estimateMedia", ({ data }) => {
                received.push(data);
                return { success: true, data: genericEstimate };
            }),
        );

        const estimate = await requestPageVideoEstimate({
            source: {
                kind: "direct",
                url: "https://cdn.example.com/clip.mp4",
                videoHeight: 720,
            },
            title: "Clip",
        });

        expect(estimate).toEqual(genericEstimate);
        expect(received).toEqual([
            {
                kind: "generic",
                source: {
                    kind: "direct",
                    url: "https://cdn.example.com/clip.mp4",
                    videoHeight: 720,
                },
                title: "Clip",
            },
        ]);
    });
});
