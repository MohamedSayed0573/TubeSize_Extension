import { describe, expect, test } from "bun:test";

import type { AudioStreamInfo } from "@app-types/platforms.types";
import { clearMediaCache } from "@shared/extension/mediaCache";
import { Effect } from "effect";

import { estimateYoutube } from "@/entrypoints/background/platforms/youtube";
import { extractYtInitialResponse } from "@/entrypoints/background/platforms/youtube/innertube";

import { effectTest } from "../../effectTest";
import { stubFetch } from "../../fetchStub";
import { readAsset, readJsonAsset } from "./helpers";

const audio: AudioStreamInfo = {
    formatId: 251,
    codec: "opus",
    bitrate: 146_084,
    sizeBytes: 39_809_506,
    bytesPerSecond: 39_809_506 / 2363,
    itags: [
        { formatId: 140, codec: "aac", bitrate: 132_615, sizeBytes: 38_241_475 },
        { formatId: 249, codec: "opus", bitrate: 54_527, sizeBytes: 14_787_615 },
        { formatId: 250, codec: "opus", bitrate: 80_166, sizeBytes: 21_589_377 },
        { formatId: 251, codec: "opus", bitrate: 146_084, sizeBytes: 39_809_506 },
    ],
};

const liveAudio: AudioStreamInfo = {
    formatId: 140,
    codec: "aac",
    bitrate: 144_000,
    sizeBytes: 64_800_000,
    bytesPerSecond: 18_000,
    itags: [{ formatId: 140, codec: "aac", bitrate: 144_000, sizeBytes: 64_800_000 }],
};

describe("extractYtInitialResponse", () => {
    test(
        "should extract YtInitialPlayerResponse from html page",
        effectTest(function* () {
            const ytInitialPlayerResponse = readAsset("ytInitialPlayerResponse.json");
            const html = `<script>var ytInitialPlayerResponse = ${ytInitialPlayerResponse};</script>`;

            const result = yield* extractYtInitialResponse("I82j7AzMU80", html);
            expect(result.videoDetails).toMatchObject({
                videoId: "I82j7AzMU80",
                title: "How does Claude Code *actually* work?",
                author: "Theo - t3․gg",
                lengthSeconds: "2363",
            });
            expect(result.streamingData.adaptiveFormats.length).toBeGreaterThan(0);
        }),
    );

    test(
        "extracts ytInitialPlayerResponse when title and shortDescription contain '};' and escaped quotes",
        effectTest(function* () {
            const base = readJsonAsset("ytInitialPlayerResponse.json");
            const title = 'Fix "};" parsing \\"bug\\"}; done';
            const payload = {
                ...base,
                videoDetails: {
                    ...base.videoDetails,
                    title,
                    shortDescription: 'function demo() { return "};"; }; // \\\\"};',
                },
            };
            const html = `<script>var ytInitialPlayerResponse = ${JSON.stringify(payload)};</script>`;

            const result = yield* extractYtInitialResponse("I82j7AzMU80", html);

            expect(result.videoDetails.videoId).toBe("I82j7AzMU80");
            expect(result.videoDetails.title).toBe(title);
            expect(result.streamingData.adaptiveFormats.length).toBeGreaterThan(0);
        }),
    );

    test(
        "falls back to fetching YouTube watch HTML when caller HTML fails to extract, parse, or match mediaId",
        effectTest(function* () {
            const validJson = readAsset("ytInitialPlayerResponse.json");
            const validWatchHtml = `<script>var ytInitialPlayerResponse = ${validJson};</script>`;
            const requestedUrls: string[] = [];

            stubFetch(async (input) => {
                requestedUrls.push(input.toString());
                return new Response(validWatchHtml, { status: 200 });
            });

            const noAssignment = yield* extractYtInitialResponse(
                "I82j7AzMU80",
                "<script>if (window.ytInitialPlayerResponse) {}</script>",
            );
            expect(noAssignment.videoDetails.videoId).toBe("I82j7AzMU80");

            const invalidJson = yield* extractYtInitialResponse(
                "I82j7AzMU80",
                '<script>var ytInitialPlayerResponse = {"videoDetails": {;</script>',
            );
            expect(invalidJson.videoDetails.videoId).toBe("I82j7AzMU80");

            const mismatched = readJsonAsset("ytInitialPlayerResponse.json");
            mismatched.videoDetails.videoId = "staleVideoId";
            const wrongVideoId = yield* extractYtInitialResponse(
                "I82j7AzMU80",
                `<script>var ytInitialPlayerResponse = ${JSON.stringify(mismatched)};</script>`,
            );
            expect(wrongVideoId.videoDetails.videoId).toBe("I82j7AzMU80");

            expect(requestedUrls).toEqual([
                "https://www.youtube.com/watch?v=I82j7AzMU80",
                "https://www.youtube.com/watch?v=I82j7AzMU80",
                "https://www.youtube.com/watch?v=I82j7AzMU80",
            ]);
        }),
    );
});

describe("estimateYoutube", () => {
    test(
        "returns normalized VOD metadata, audio, and keeps Shorts flag scoped to the request URL",
        effectTest(function* () {
            yield* Effect.promise(() => clearMediaCache());
            const html = `<script>var ytInitialPlayerResponse = ${readAsset("ytInitialPlayerResponse.json")};</script>`;

            const shorts = yield* estimateYoutube(
                { kind: "media", platform: "youtube", mediaId: "I82j7AzMU80", isShorts: true },
                { html, av1Supported: false },
            );

            expect(shorts.contentType).toBe("vod");
            expect(shorts.title).toBe("How does Claude Code *actually* work?");
            expect(shorts.channelName).toBe("Theo - t3․gg");
            expect(shorts.audio).toEqual(audio);
            expect(shorts.contentType === "vod" && shorts.isShorts).toBe(true);

            const watchFromCache = yield* estimateYoutube({
                kind: "media",
                platform: "youtube",
                mediaId: "I82j7AzMU80",
                isShorts: false,
            });
            expect(watchFromCache.contentType === "vod" && watchFromCache.isShorts).toBeFalsy();

            const shortsFromCache = yield* estimateYoutube({
                kind: "media",
                platform: "youtube",
                mediaId: "I82j7AzMU80",
                isShorts: true,
            });
            expect(shortsFromCache.contentType === "vod" && shortsFromCache.isShorts).toBe(true);
        }),
    );

    test(
        "caches an estimate only once AV1 support is known",
        effectTest(function* () {
            yield* Effect.promise(() => clearMediaCache());
            const html = `<script>var ytInitialPlayerResponse = ${readAsset("ytInitialPlayerResponse.json")};</script>`;
            const fetchSpy = stubFetch(async () => new Response(html, { status: 200 }));
            const media = {
                kind: "media",
                platform: "youtube",
                mediaId: "I82j7AzMU80",
                isShorts: false,
            } as const;

            yield* estimateYoutube(media, { html });
            yield* estimateYoutube(media);
            expect(fetchSpy).toHaveBeenCalledTimes(1);

            yield* estimateYoutube(media, { html, av1Supported: true });
            yield* estimateYoutube(media);
            expect(fetchSpy).toHaveBeenCalledTimes(1);
        }),
    );

    test(
        "returns normalized live metadata and audio for a live stream",
        effectTest(function* () {
            yield* Effect.promise(() => clearMediaCache());
            const html = `<script>var ytInitialPlayerResponse = ${readAsset("ytInitialPlayerResponseLive.json")};</script>`;

            const data = yield* estimateYoutube(
                { kind: "media", platform: "youtube", mediaId: "feSFplc7tMY", isShorts: false },
                { html },
            );

            expect(data.contentType).toBe("live");
            expect(data.title).toBe("🔴LIVE Manchester Airport Plane Spotting 🛫");
            expect(data.channelName).toBe("Think Planes");
            expect(data.audio).toEqual(liveAudio);
        }),
    );
});
