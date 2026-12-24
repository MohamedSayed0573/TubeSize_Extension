import { describe, expect, test } from "bun:test";

import type { AudioStreamInfo } from "@app-types/platforms.types";
import { Effect, Fiber } from "effect";

import { estimateYoutube } from "@/entrypoints/background/platforms/youtube";
import { extractYtInitialResponse } from "@/entrypoints/background/platforms/youtube/innertube";

import { effectTest } from "../../effectTest";
import { stubFetch } from "../../fetchStub";
import { readAsset, readJsonAsset, wrapPlayer } from "./helpers";

const VIDEO = {
    kind: "media",
    platform: "youtube",
    mediaId: "I82j7AzMU80",
    isShorts: false,
} as const;
const WATCH_HTML = `<script>var ytInitialPlayerResponse = ${readAsset("ytInitialPlayerResponse.json")};</script>`;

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

            const result = yield* extractYtInitialResponse("I82j7AzMU80", wrapPlayer(payload));

            expect(result.videoDetails.videoId).toBe("I82j7AzMU80");
            expect(result.videoDetails.title).toBe(title);
            expect(result.streamingData.adaptiveFormats.length).toBeGreaterThan(0);
        }),
    );

    test.each([
        ["has no player response", "<script>if (window.ytInitialPlayerResponse) {}</script>"],
        [
            "has a cut-off player response",
            '<script>var ytInitialPlayerResponse = {"videoDetails": {;</script>',
        ],
        [
            "still describes the previous video",
            wrapPlayer({
                playabilityStatus: { status: "LIVE_STREAM_OFFLINE", reason: "Old stream offline" },
                videoDetails: { videoId: "staleVideoId" },
            }),
        ],
    ])(
        "fetches the watch page when the tab's HTML %s",
        effectTest(function* (_case, tabHtml) {
            const fetchSpy = stubFetch(() => new Response(WATCH_HTML));

            const result = yield* extractYtInitialResponse("I82j7AzMU80", tabHtml);

            expect(result.videoDetails.videoId).toBe("I82j7AzMU80");
            expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
                "https://www.youtube.com/watch?v=I82j7AzMU80",
            ]);
        }),
    );
});

describe("estimateYoutube", () => {
    test(
        "returns normalized VOD metadata and audio, and keeps the Shorts flag out of the cache",
        effectTest(function* () {
            const shorts = yield* estimateYoutube(
                { ...VIDEO, isShorts: true },
                { html: WATCH_HTML, av1Supported: false },
            );
            expect(shorts).toMatchObject({
                contentType: "vod",
                title: "How does Claude Code *actually* work?",
                channelName: "Theo - t3․gg",
                durationSeconds: 2363,
                audio,
                isShorts: true,
            });

            expect(yield* estimateYoutube(VIDEO)).not.toHaveProperty("isShorts");
        }),
    );

    test(
        "caches an estimate only once AV1 support is known",
        effectTest(function* () {
            const fetchSpy = stubFetch(() => new Response(WATCH_HTML));

            yield* estimateYoutube(VIDEO, { html: WATCH_HTML });
            yield* estimateYoutube(VIDEO);
            expect(fetchSpy).toHaveBeenCalledTimes(1);

            yield* estimateYoutube(VIDEO, { html: WATCH_HTML, av1Supported: true });
            yield* estimateYoutube(VIDEO);
            expect(fetchSpy).toHaveBeenCalledTimes(1);
        }),
    );

    test(
        "returns normalized live metadata and audio for a live stream",
        effectTest(function* () {
            const html = `<script>var ytInitialPlayerResponse = ${readAsset("ytInitialPlayerResponseLive.json")};</script>`;

            expect(
                yield* estimateYoutube({ ...VIDEO, mediaId: "feSFplc7tMY" }, { html }),
            ).toMatchObject({
                contentType: "live",
                title: "🔴LIVE Manchester Airport Plane Spotting 🛫",
                channelName: "Think Planes",
                audio: liveAudio,
            });
        }),
    );

    test(
        "shares one page download between simultaneous estimates, then downloads again",
        effectTest(function* () {
            const fetchSpy = stubFetch(() => new Response(WATCH_HTML));

            const estimates = yield* Effect.all(
                [estimateYoutube(VIDEO), estimateYoutube({ ...VIDEO, isShorts: true })],
                { concurrency: "unbounded" },
            );
            expect(estimates.map(({ title }) => title)).toEqual([
                "How does Claude Code *actually* work?",
                "How does Claude Code *actually* work?",
            ]);
            expect(fetchSpy).toHaveBeenCalledTimes(1);

            yield* estimateYoutube(VIDEO);
            expect(fetchSpy).toHaveBeenCalledTimes(2);
        }),
    );

    test(
        "stops a shared download only once every estimate waiting for it is cancelled",
        effectTest(function* () {
            const requested = Promise.withResolvers<AbortSignal>();
            stubFetch((_url, init) => {
                requested.resolve(init!.signal!);
                return new Promise<Response>(() => {});
            });
            const [first, second] = yield* Effect.all([
                Effect.forkChild(estimateYoutube(VIDEO)),
                Effect.forkChild(estimateYoutube(VIDEO)),
            ]);
            const signal = yield* Effect.promise(() => requested.promise);

            yield* Fiber.interrupt(first);
            expect(signal.aborted).toBe(false);

            yield* Fiber.interrupt(second);
            expect(signal.aborted).toBe(true);
        }),
    );
});
