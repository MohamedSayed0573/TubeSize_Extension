import { describe, expect, test } from "bun:test";

import { Effect } from "effect";

import { estimateTwitch } from "@/entrypoints/background/platforms/twitch";

import { effectTest } from "../../effectTest";
import { stubFetch } from "../../fetchStub";
import { MASTER_M3U8, stubTwitchGql } from "./helpers";

const VOD = {
    kind: "media",
    platform: "twitch",
    contentType: "vod",
    mediaId: "2748008198",
} as const;
const TOKEN = { value: "tok", signature: "sig" };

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

            const first = yield* estimateTwitch(VOD);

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
            const second = yield* estimateTwitch(VOD);
            expect(second).toEqual(first);
            expect(fetchSpy).not.toHaveBeenCalled();
        }),
    );

    test.each([
        ["no playback token", { videoPlaybackAccessToken: null, video: null }],
        ["no video", { videoPlaybackAccessToken: TOKEN, video: null }],
    ])(
        "classifies a VOD with %s as unavailable",
        effectTest(function* (_case, data) {
            stubTwitchGql(data);

            expect(yield* Effect.flip(estimateTwitch(VOD))).toMatchObject({ code: "unavailable" });
        }),
    );

    test(
        "falls back to the owner's display name when the login is absent",
        effectTest(function* () {
            stubTwitchGql({
                videoPlaybackAccessToken: TOKEN,
                video: { lengthSeconds: 600, owner: { displayName: "Hivise" } },
            });

            const estimate = yield* estimateTwitch(VOD);

            expect(estimate).toMatchObject({ channelName: "Hivise" });
            expect(estimate).not.toHaveProperty("channelUrl");
        }),
    );
});
