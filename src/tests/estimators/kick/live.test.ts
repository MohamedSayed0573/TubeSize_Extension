import { describe, expect, test } from "bun:test";

import { getMediaCache } from "@shared/extension/mediaCache";
import { Effect } from "effect";

import { estimateKick } from "@/entrypoints/background/platforms/kick";

import { effectTest } from "../../effectTest";
import { stubFetch } from "../../fetchStub";
import { MASTER_M3U8 } from "./helpers";

const LIVE_MEDIA_M3U8 = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:2
#EXTINF:2.0,live
https://cdn.kick.example/seg-0.ts
#EXTINF:2.0,live
https://cdn.kick.example/seg-1.ts
#EXTINF:2.0,live
https://cdn.kick.example/seg-2.ts
#EXTINF:2.0,live
https://cdn.kick.example/seg-3.ts
`;

function liveMedia(channelName: string) {
    return {
        kind: "media",
        platform: "kick",
        contentType: "live",
        mediaId: channelName,
        channelName,
    } as const;
}

describe("estimateKick (live)", () => {
    test(
        "extracts escaped streamId, POSTs playback info, and uses BANDWIDTH for non-popup requests",
        effectTest(function* () {
            let playbackMethod: string | undefined;
            let playbackBody: string | undefined;

            stubFetch((input, init) => {
                const url = input.toString();
                if (url === "https://kick.com/xqc") {
                    return new Response(
                        String.raw`<script>{\"vod_id\":\"stream-abc-123\"}</script>`,
                        {
                            status: 200,
                        },
                    );
                }
                if (url === "https://web.kick.com/api/v1/stream/stream-abc-123/playback") {
                    playbackMethod = init?.method;
                    playbackBody = typeof init?.body === "string" ? init.body : undefined;
                    return Response.json({
                        playback_url: { live: "https://cdn.kick.example/master.m3u8" },
                    });
                }
                if (url === "https://cdn.kick.example/master.m3u8") {
                    return new Response(MASTER_M3U8, { status: 200 });
                }
                return new Response("Not found", { status: 404 });
            });

            const data = yield* estimateKick(liveMedia("xqc"), { isFromPopup: false });

            expect(data).toEqual({
                platform: "kick",
                contentType: "live",
                channelName: "xqc",
                channelUrl: "https://kick.com/xqc",
                formats: [
                    { kind: "live", resolution: 1080, sizePerSecondBytes: 800_000 },
                    { kind: "live", resolution: 720, sizePerSecondBytes: 300_000 },
                ],
            });
            expect(playbackMethod).toBe("POST");
            expect(JSON.parse(playbackBody ?? "{}")).toMatchObject({
                video_player: { player: { player_name: "web" } },
                video_session: { page_type: "channel" },
            });
            expect(yield* Effect.promise(() => getMediaCache("kick", "xqc"))).toBeNull();
        }),
    );

    test(
        "extracts unescaped streamId and uses HLS segment sampling for popup requests",
        effectTest(function* () {
            stubFetch((input) => {
                const url = input.toString();
                if (url === "https://kick.com/trainwreckstv") {
                    return new Response(`{"vod_id":"unescaped-id-99"}`, { status: 200 });
                }
                if (url === "https://web.kick.com/api/v1/stream/unescaped-id-99/playback") {
                    return Response.json({
                        playback_url: { live: "https://cdn.kick.example/master.m3u8" },
                    });
                }
                if (url === "https://cdn.kick.example/master.m3u8") {
                    return new Response(
                        `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720\nhttps://cdn.kick.example/720p.m3u8\n`,
                        { status: 200 },
                    );
                }
                if (url === "https://cdn.kick.example/720p.m3u8") {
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

            const data = yield* estimateKick(liveMedia("trainwreckstv"), { isFromPopup: true });

            expect(data).toEqual({
                platform: "kick",
                contentType: "live",
                channelName: "trainwreckstv",
                channelUrl: "https://kick.com/trainwreckstv",
                formats: [{ kind: "live", resolution: 720, sizePerSecondBytes: 500_000 }],
            });
        }),
    );

    test.each([
        ["has no live playlist", () => Response.json({ playback_url: {} })],
        ["is missing", () => new Response("Not Found", { status: 404 })],
    ])(
        "classifies a channel as offline when its playback info %s",
        effectTest(function* (_case, playbackResponse) {
            stubFetch((input) =>
                input.toString() === "https://kick.com/xqc"
                    ? new Response(`{"vod_id":"stream-1"}`)
                    : playbackResponse(),
            );

            expect(yield* Effect.flip(estimateKick(liveMedia("xqc")))).toMatchObject({
                code: "stream_offline",
            });
        }),
    );
});
