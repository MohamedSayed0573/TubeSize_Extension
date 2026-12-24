import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import type { MediaEstimateErrorCode } from "@shared/domain/mediaEstimateError";
import { getMediaCache } from "@shared/extension/mediaCache";
import { Effect } from "effect";

import { estimateTwitch } from "@/entrypoints/background/platforms/twitch";

import { effectTest } from "../../effectTest";
import { stubFetch } from "../../fetchStub";
import { MASTER_M3U8, stubTwitchGql } from "./helpers";

function readAsset(name: string): string {
    return fs.readFileSync(path.join(process.cwd(), "src", "tests", "assets", name), "utf8");
}

const LIVE_MEDIA_M3U8 = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:2
#EXTINF:2.0,live
https://cdn.twitch.example/seg-0.ts
#EXTINF:2.0,live
https://cdn.twitch.example/seg-1.ts
#EXTINF:2.0,live
https://cdn.twitch.example/seg-2.ts
#EXTINF:2.0,live
https://cdn.twitch.example/seg-3.ts
`;

const HIVISE = {
    kind: "media",
    platform: "twitch",
    contentType: "live",
    mediaId: "hivise",
    channelName: "hivise",
} as const;

function forbiddenToken(forbiddenReasonCode: string) {
    return { value: "", signature: "", authorization: { isForbidden: true, forbiddenReasonCode } };
}

describe("estimateTwitch (live)", () => {
    test(
        "extracts client ID from Twitch HTML, posts live GQL variables, and uses BANDWIDTH for non-popup requests",
        effectTest(function* () {
            const twitchHtml = readAsset("twitch.html");
            let gqlHeaders: HeadersInit | undefined;
            let gqlVariables: Record<string, unknown> | undefined;
            let usherUrl: string | undefined;

            stubFetch(async (input, init) => {
                const url = input.toString();
                if (url === "https://www.twitch.tv/hivise") {
                    return new Response(twitchHtml, { status: 200 });
                }
                if (url === "https://gql.twitch.tv/gql") {
                    gqlHeaders = init?.headers;
                    gqlVariables = (
                        JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
                            variables: Record<string, unknown>;
                        }
                    ).variables;
                    return Response.json({
                        data: {
                            streamPlaybackAccessToken: {
                                value: '{"token":"live"}',
                                signature: "live-signature",
                            },
                        },
                    });
                }
                if (url.startsWith("https://usher.ttvnw.net/api/v2/channel/hls/hivise.m3u8")) {
                    usherUrl = url;
                    return new Response(MASTER_M3U8, { status: 200 });
                }
                return new Response("Not found", { status: 404 });
            });

            const data = yield* estimateTwitch(HIVISE, { isFromPopup: false });

            expect(data).toEqual({
                platform: "twitch",
                contentType: "live",
                channelName: "hivise",
                channelUrl: "https://www.twitch.tv/hivise",
                formats: [
                    { kind: "live", resolution: 720, sizePerSecondBytes: 325_302.25 },
                    { kind: "live", resolution: 480, sizePerSecondBytes: 203_427.25 },
                ],
            });
            expect(gqlHeaders).toEqual({
                "Client-Id": "kimne78kx3ncx6brgo4mv6wki5et0ko",
                "Content-Type": "application/json",
            });
            expect(gqlVariables).toEqual({
                login: "hivise",
                isLive: true,
                vodID: "",
                isVod: false,
                playerType: "site",
                platform: "web",
            });
            expect(usherUrl).toBe(
                "https://usher.ttvnw.net/api/v2/channel/hls/hivise.m3u8?token=%7B%22token%22%3A%22live%22%7D&sig=live-signature&allow_source=true",
            );
            expect(yield* Effect.promise(() => getMediaCache("twitch", "hivise"))).toBeNull();
        }),
    );

    test(
        "uses HLS segment sampling for popup requests",
        effectTest(function* () {
            stubFetch(async (input) => {
                const url = input.toString();
                if (url === "https://www.twitch.tv/hivise") {
                    return new Response('clientId = "live-client-id"', { status: 200 });
                }
                if (url === "https://gql.twitch.tv/gql") {
                    return Response.json({
                        data: {
                            streamPlaybackAccessToken: {
                                value: '{"token":"live"}',
                                signature: "live-signature",
                            },
                        },
                    });
                }
                if (url.startsWith("https://usher.ttvnw.net/api/v2/channel/hls/hivise.m3u8")) {
                    return new Response(
                        `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720\nhttps://cdn.twitch.example/720p.m3u8\n`,
                        { status: 200 },
                    );
                }
                if (url === "https://cdn.twitch.example/720p.m3u8") {
                    return new Response(LIVE_MEDIA_M3U8, { status: 200 });
                }
                if (url.includes("/seg-")) {
                    return new Response("x", {
                        status: 206,
                        headers: { "content-range": "bytes 0-0/1000000" },
                    });
                }
                return new Response("Not found", { status: 404 });
            });

            const data = yield* estimateTwitch(HIVISE, { isFromPopup: true });

            expect(data).toEqual({
                platform: "twitch",
                contentType: "live",
                channelName: "hivise",
                channelUrl: "https://www.twitch.tv/hivise",
                formats: [{ kind: "live", resolution: 720, sizePerSecondBytes: 500_000 }],
            });
        }),
    );

    test.each<[string, MediaEstimateErrorCode, unknown]>([
        ["no playback token", "unavailable", null],
        ["a subscriber-only stream", "members_only", forbiddenToken("SUBSCRIBER_ONLY")],
        ["a geo-blocked stream", "geo_blocked", forbiddenToken("GEOBLOCKED")],
        ["a stream blocked for another reason", "restricted_content", forbiddenToken("DMCA")],
    ])(
        "classifies %s as %s",
        effectTest(function* (_case, code, streamPlaybackAccessToken) {
            stubTwitchGql({ streamPlaybackAccessToken });

            expect(yield* Effect.flip(estimateTwitch(HIVISE))).toMatchObject({ code });
        }),
    );
});
