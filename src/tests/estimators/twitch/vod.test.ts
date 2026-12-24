import { describe, expect, test } from "bun:test";

import type { ParsedTwitchMedia } from "@shared/domain/platformUrl";
import { Effect } from "effect";

import { estimateTwitch } from "@/entrypoints/background/platforms/twitch";

import { effectTest } from "../../effectTest";
import { stubFetch } from "../../fetchStub";
import { MASTER_M3U8 } from "./helpers";

describe("estimateTwitch (vod)", () => {
    test(
        "fetches VOD token and master M3U8, caches the result, and serves cache hits without fetching",
        effectTest(function* () {
            let gqlVariables: Record<string, unknown> | undefined;
            let usherUrl: string | undefined;

            const fetchSpy = stubFetch(async (input, init) => {
                const url = input.toString();
                if (url === "https://www.twitch.tv/videos/2748008198") {
                    return new Response('clientId = "vod-client-id"', { status: 200 });
                }
                if (url === "https://gql.twitch.tv/gql") {
                    gqlVariables = (
                        JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
                            variables: Record<string, unknown>;
                        }
                    ).variables;
                    return Response.json({
                        data: {
                            videoPlaybackAccessToken: {
                                value: '{"token":"vod"}',
                                signature: "vod-signature",
                            },
                            video: {
                                lengthSeconds: 3600,
                                title: "Ranked grind to Radiant",
                                owner: { login: "hivise", displayName: "Hivise" },
                            },
                        },
                    });
                }
                if (url.startsWith("https://usher.ttvnw.net/vod/v2/2748008198.m3u8")) {
                    usherUrl = url;
                    return new Response(MASTER_M3U8, { status: 200 });
                }
                return new Response("Not found", { status: 404 });
            });

            const vodMedia: ParsedTwitchMedia = {
                kind: "media",
                platform: "twitch",
                contentType: "vod",
                mediaId: "2748008198",
            };

            const first = yield* estimateTwitch(vodMedia);

            expect(first).toEqual({
                platform: "twitch",
                contentType: "vod",
                title: "Ranked grind to Radiant",
                channelName: "hivise",
                channelUrl: "https://www.twitch.tv/hivise",
                durationSeconds: 3600,
                formats: [
                    {
                        kind: "vod",
                        resolution: 720,
                        sizeBytes: Math.round(325_302.25 * 3600),
                        sizePerSecondBytes: 325_302.25,
                    },
                    {
                        kind: "vod",
                        resolution: 480,
                        sizeBytes: Math.round(203_427.25 * 3600),
                        sizePerSecondBytes: 203_427.25,
                    },
                ],
            });
            expect(gqlVariables).toEqual({
                login: "",
                isLive: false,
                vodID: "2748008198",
                isVod: true,
                playerType: "site",
                platform: "web",
            });
            expect(usherUrl).toBe(
                "https://usher.ttvnw.net/vod/v2/2748008198.m3u8?token=%7B%22token%22%3A%22vod%22%7D&sig=vod-signature&allow_source=true",
            );

            fetchSpy.mockClear();
            const second = yield* estimateTwitch(vodMedia);
            expect(second).toEqual(first);
            expect(fetchSpy).not.toHaveBeenCalled();
        }),
    );

    test(
        "rejects when VOD duration is missing or master M3U8 has no playlists",
        effectTest(function* () {
            stubFetch(async (input) => {
                if (input.toString() === "https://www.twitch.tv/videos/1111") {
                    return new Response('clientId = "vod-client-id"', { status: 200 });
                }
                return Response.json({
                    data: {
                        videoPlaybackAccessToken: { value: "tok", signature: "sig" },
                    },
                });
            });
            expect(
                yield* Effect.flip(
                    estimateTwitch({
                        kind: "media",
                        platform: "twitch",
                        contentType: "vod",
                        mediaId: "1111",
                    }),
                ),
            ).toMatchObject({
                message: expect.stringContaining("Failed to get Twitch VOD duration"),
            });

            stubFetch(async (input) => {
                const url = input.toString();
                if (url === "https://www.twitch.tv/videos/2222") {
                    return new Response('clientId = "vod-client-id"', { status: 200 });
                }
                if (url === "https://gql.twitch.tv/gql") {
                    return Response.json({
                        data: {
                            videoPlaybackAccessToken: { value: "tok", signature: "sig" },
                            video: { lengthSeconds: 120 },
                        },
                    });
                }
                return new Response("#EXTM3U\n", { status: 200 });
            });
            expect(
                yield* Effect.flip(
                    estimateTwitch({
                        kind: "media",
                        platform: "twitch",
                        contentType: "vod",
                        mediaId: "2222",
                    }),
                ),
            ).toMatchObject({
                message: expect.stringContaining("No playlists found in master M3U8"),
            });
        }),
    );

    test(
        "rejects with domain errors when GQL returns null video, null token, 403 sub-only VOD, 404 VOD, or network error",
        effectTest(function* () {
            stubFetch(async (input) => {
                if (input.toString() === "https://www.twitch.tv/videos/3333") {
                    return new Response('clientId = "vod-client-id"', { status: 200 });
                }
                return Response.json({
                    data: {
                        videoPlaybackAccessToken: { value: "tok", signature: "sig" },
                        video: null,
                    },
                });
            });
            expect(
                yield* Effect.flip(
                    estimateTwitch({
                        kind: "media",
                        platform: "twitch",
                        contentType: "vod",
                        mediaId: "3333",
                    }),
                ),
            ).toMatchObject({
                name: "MediaEstimateError",
                code: "unavailable",
                message: "Failed to get Twitch VOD duration",
            });

            stubFetch(async (input) => {
                if (input.toString() === "https://www.twitch.tv/videos/4444") {
                    return new Response('clientId = "vod-client-id"', { status: 200 });
                }
                return Response.json({
                    data: {
                        videoPlaybackAccessToken: null,
                        video: null,
                    },
                });
            });
            expect(
                yield* Effect.flip(
                    estimateTwitch({
                        kind: "media",
                        platform: "twitch",
                        contentType: "vod",
                        mediaId: "4444",
                    }),
                ),
            ).toMatchObject({
                name: "MediaEstimateError",
                code: "unavailable",
                message: "Failed to get stream playback access token",
            });

            stubFetch(async (input) => {
                const url = input.toString();
                if (url === "https://www.twitch.tv/videos/5555") {
                    return new Response('clientId = "vod-client-id"', { status: 200 });
                }
                if (url === "https://gql.twitch.tv/gql") {
                    return Response.json({
                        data: {
                            videoPlaybackAccessToken: { value: "tok", signature: "sig" },
                            video: { lengthSeconds: 600 },
                        },
                    });
                }
                return new Response("Subscriber only", { status: 403 });
            });
            expect(
                yield* Effect.flip(
                    estimateTwitch({
                        kind: "media",
                        platform: "twitch",
                        contentType: "vod",
                        mediaId: "5555",
                    }),
                ),
            ).toMatchObject({
                name: "MediaEstimateError",
                code: "restricted_content",
            });

            stubFetch(async (input) => {
                const url = input.toString();
                if (url === "https://www.twitch.tv/videos/6666") {
                    return new Response('clientId = "vod-client-id"', { status: 200 });
                }
                if (url === "https://gql.twitch.tv/gql") {
                    return Response.json({
                        data: {
                            videoPlaybackAccessToken: { value: "tok", signature: "sig" },
                            video: { lengthSeconds: 600 },
                        },
                    });
                }
                return new Response("Not Found", { status: 404 });
            });
            expect(
                yield* Effect.flip(
                    estimateTwitch({
                        kind: "media",
                        platform: "twitch",
                        contentType: "vod",
                        mediaId: "6666",
                    }),
                ),
            ).toMatchObject({
                name: "MediaEstimateError",
                code: "unavailable",
            });

            stubFetch(async (input) => {
                if (input.toString() === "https://www.twitch.tv/videos/7777") {
                    return new Response('clientId = "vod-client-id"', { status: 200 });
                }
                return new Response("Rate limited", { status: 429 });
            });
            expect(
                yield* Effect.flip(
                    estimateTwitch({
                        kind: "media",
                        platform: "twitch",
                        contentType: "vod",
                        mediaId: "7777",
                    }),
                ),
            ).toMatchObject({
                name: "MediaEstimateError",
                code: "rate_limited",
            });
        }),
    );

    test(
        "falls back to owner displayName and omits title fields when absent",
        effectTest(function* () {
            stubFetch(async (input) => {
                if (input.toString() === "https://gql.twitch.tv/gql") {
                    return Response.json({
                        data: {
                            videoPlaybackAccessToken: { value: "tok", signature: "sig" },
                            video: {
                                lengthSeconds: 600,
                                owner: { displayName: "Hivise" },
                            },
                        },
                    });
                }
                if (input.toString() === "https://www.twitch.tv/videos/8888") {
                    return new Response('clientId = "vod-client-id"', { status: 200 });
                }
                return new Response(MASTER_M3U8, { status: 200 });
            });

            const withDisplayName = yield* estimateTwitch({
                kind: "media",
                platform: "twitch",
                contentType: "vod",
                mediaId: "8888",
            });

            expect(withDisplayName).toMatchObject({ channelName: "Hivise" });
            expect(withDisplayName).not.toHaveProperty("title");
            expect(withDisplayName).not.toHaveProperty("channelUrl");

            stubFetch(async (input) => {
                if (input.toString() === "https://gql.twitch.tv/gql") {
                    return Response.json({
                        data: {
                            videoPlaybackAccessToken: { value: "tok", signature: "sig" },
                            video: { lengthSeconds: 600 },
                        },
                    });
                }
                return new Response(MASTER_M3U8, { status: 200 });
            });

            const withoutOwner = yield* estimateTwitch({
                kind: "media",
                platform: "twitch",
                contentType: "vod",
                mediaId: "9999",
            });

            expect(withoutOwner).not.toHaveProperty("title");
            expect(withoutOwner).not.toHaveProperty("channelName");
            expect(withoutOwner).not.toHaveProperty("channelUrl");
        }),
    );
});
