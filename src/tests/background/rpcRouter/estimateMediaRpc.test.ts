import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { requestMediaEstimate } from "@shared/domain/mediaEstimateClient";
import { MediaEstimateError } from "@shared/domain/mediaEstimateError";
import { getMediaCache } from "@shared/extension/mediaCache";
import { storage } from "@wxt-dev/storage";

import { sendBackgroundMessage } from "@/messaging";

import { stubFetch } from "../../fetchStub";
import { setupRpcRouterHarness } from "./helpers";

const { ensureRpcRouterAttached } = setupRpcRouterHarness();

function readAsset(name: string): string {
    return fs.readFileSync(path.join(process.cwd(), "src", "tests", "assets", name), "utf8").trim();
}

const TWITCH_MASTER_M3U8 = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-STREAM-INF:BANDWIDTH=6400000,RESOLUTION=1920x1080
https://cdn.twitch.example/1080p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720
https://cdn.twitch.example/720p.m3u8
`;

const TWITCH_LIVE_MEDIA_M3U8 = `#EXTM3U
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

describe("attachRpcRouter estimateMedia RPC", () => {
    test("routes YouTube URLs through estimateMedia for success, Shorts, and invalid URLs", async () => {
        ensureRpcRouterAttached();
        const html = `<script>var ytInitialPlayerResponse = ${readAsset("ytInitialPlayerResponse.json")};</script>`;

        const ok = await sendBackgroundMessage("estimateMedia", {
            kind: "platform",
            url: "https://www.youtube.com/watch?v=I82j7AzMU80",
            html,
            av1Supported: false,
        });
        expect(ok.success).toBe(true);
        if (ok.success) {
            expect(ok.data.platform).toBe("youtube");
            expect(ok.data.contentType).toBe("vod");
            expect(ok.data.title).toBe("How does Claude Code *actually* work?");
            expect(ok.data.contentType === "vod" && ok.data.isShorts).toBeFalsy();
        }

        const shorts = await sendBackgroundMessage("estimateMedia", {
            kind: "platform",
            url: "https://www.youtube.com/shorts/I82j7AzMU80",
        });
        expect(shorts.success).toBe(true);
        if (shorts.success) {
            expect(shorts.data.contentType === "vod" && shorts.data.isShorts).toBe(true);
        }

        const bad = await sendBackgroundMessage("estimateMedia", {
            kind: "platform",
            url: "https://www.youtube.com/",
            html,
        });
        expect(bad).toEqual({
            success: false,
            message: "Unsupported or non-media URL",
            errorCode: "unsupported_url",
        });

        const emptyHtml = `<script>var ytInitialPlayerResponse = ${JSON.stringify({
            streamingData: { adaptiveFormats: [] },
            videoDetails: {
                videoId: "empty123456",
                title: "Empty",
                author: "Channel",
                lengthSeconds: "60",
                isLive: false,
                thumbnail: { thumbnails: [] },
            },
        })};</script>`;
        const emptyFormats = await sendBackgroundMessage("estimateMedia", {
            kind: "platform",
            url: "https://www.youtube.com/watch?v=empty123456",
            html: emptyHtml,
        });
        expect(emptyFormats).toEqual({
            success: false,
            message: "No video formats found for this video",
            errorCode: "no_formats",
        });

        const restrictedHtml = `<script>var ytInitialPlayerResponse = ${JSON.stringify({
            playabilityStatus: {
                status: "LOGIN_REQUIRED",
                reason: "Sign in to confirm your age",
            },
            videoDetails: { videoId: "age12345678" },
        })};</script>`;
        await expect(
            requestMediaEstimate("https://www.youtube.com/watch?v=age12345678", {
                html: restrictedHtml,
            }),
        ).rejects.toEqual(
            new MediaEstimateError("sign_in_required", "Sign in to confirm your age"),
        );
    });

    test("routes Twitch live URLs through estimateMedia for BANDWIDTH and popup HLS sampling and wraps errors", async () => {
        ensureRpcRouterAttached();

        const requestedUrls: string[] = [];
        stubFetch(async (input) => {
            const url = input.toString();
            requestedUrls.push(url);
            if (url === "https://www.twitch.tv/shroud") {
                return new Response('clientId = "live-client-id"', { status: 200 });
            }
            if (url === "https://gql.twitch.tv/gql") {
                return Response.json({
                    data: {
                        streamPlaybackAccessToken: {
                            value: '{"channel":"shroud"}',
                            signature: "sig-live",
                        },
                    },
                });
            }
            if (url.startsWith("https://usher.ttvnw.net/api/v2/channel/hls/shroud.m3u8")) {
                return new Response(TWITCH_MASTER_M3U8, { status: 200 });
            }
            if (
                url === "https://cdn.twitch.example/1080p.m3u8" ||
                url === "https://cdn.twitch.example/720p.m3u8"
            ) {
                return new Response(TWITCH_LIVE_MEDIA_M3U8, { status: 200 });
            }
            if (url.includes("/seg-")) {
                return new Response("x", {
                    status: 206,
                    headers: { "content-range": "bytes 0-0/1000000" },
                });
            }
            return new Response("Not found", { status: 404 });
        });

        const bandwidthRes = await sendBackgroundMessage("estimateMedia", {
            kind: "platform",
            url: "https://www.twitch.tv/shroud",
            isFromPopup: false,
        });
        expect(bandwidthRes).toEqual({
            success: true,
            data: {
                platform: "twitch",
                contentType: "live",
                channelName: "shroud",
                channelUrl: "https://www.twitch.tv/shroud",
                formats: [
                    { kind: "live", resolution: 1080, sizePerSecondBytes: 800_000 },
                    { kind: "live", resolution: 720, sizePerSecondBytes: 300_000 },
                ],
            },
        });
        expect(requestedUrls.some((url) => url.endsWith(".ts"))).toBe(false);

        const sampledRes = await sendBackgroundMessage("estimateMedia", {
            kind: "platform",
            url: "https://www.twitch.tv/shroud",
            isFromPopup: true,
        });
        expect(sampledRes).toEqual({
            success: true,
            data: {
                platform: "twitch",
                contentType: "live",
                channelName: "shroud",
                channelUrl: "https://www.twitch.tv/shroud",
                formats: [
                    { kind: "live", resolution: 1080, sizePerSecondBytes: 500_000 },
                    { kind: "live", resolution: 720, sizePerSecondBytes: 500_000 },
                ],
            },
        });

        await storage.removeItem("local:twitchClientId");
        stubFetch(async () => new Response("<html>no client id</html>", { status: 200 }));
        const errRes = await sendBackgroundMessage("estimateMedia", {
            kind: "platform",
            url: "https://www.twitch.tv/offline",
            isFromPopup: false,
        });
        expect(errRes).toEqual({
            success: false,
            message: "Failed to extract client ID from Twitch page",
            errorCode: "unknown",
        });

        stubFetch(async (input) => {
            const url = input.toString();
            if (url === "https://www.twitch.tv/offline") {
                return new Response('clientId = "live-client-id"', { status: 200 });
            }
            if (url === "https://gql.twitch.tv/gql") {
                return Response.json({
                    data: {
                        streamPlaybackAccessToken: {
                            value: '{"channel":"offline"}',
                            signature: "sig-offline",
                        },
                    },
                });
            }
            return new Response("Offline", { status: 404 });
        });
        await expect(
            requestMediaEstimate("https://www.twitch.tv/offline", { isFromPopup: false }),
        ).rejects.toMatchObject({
            name: "MediaEstimateError",
            code: "stream_offline",
        });
    });

    test("routes Twitch VOD URLs through estimateMedia with caching and error wrapping", async () => {
        ensureRpcRouterAttached();

        const fetchSpy = stubFetch(async (input) => {
            const url = input.toString();
            if (url === "https://www.twitch.tv/videos/2748008198") {
                return new Response('clientId = "vod-client-id"', { status: 200 });
            }
            if (url === "https://gql.twitch.tv/gql") {
                return Response.json({
                    data: {
                        videoPlaybackAccessToken: {
                            value: '{"vod":"2748008198"}',
                            signature: "sig-vod",
                        },
                        video: { lengthSeconds: 1800 },
                    },
                });
            }
            if (url.startsWith("https://usher.ttvnw.net/vod/v2/2748008198.m3u8")) {
                return new Response(TWITCH_MASTER_M3U8, { status: 200 });
            }
            return new Response("Not found", { status: 404 });
        });

        const first = await sendBackgroundMessage("estimateMedia", {
            kind: "platform",
            url: "https://www.twitch.tv/videos/2748008198",
        });
        expect(first).toEqual({
            success: true,
            data: {
                platform: "twitch",
                contentType: "vod",
                durationSeconds: 1800,
                formats: [
                    {
                        kind: "vod",
                        resolution: 1080,
                        sizeBytes: 1_440_000_000,
                        sizePerSecondBytes: 800_000,
                    },
                    {
                        kind: "vod",
                        resolution: 720,
                        sizeBytes: 540_000_000,
                        sizePerSecondBytes: 300_000,
                    },
                ],
            },
        });
        expect(await getMediaCache("twitch", "2748008198")).not.toBeNull();

        fetchSpy.mockClear();
        const second = await sendBackgroundMessage("estimateMedia", {
            kind: "platform",
            url: "https://www.twitch.tv/videos/2748008198",
        });
        expect(second.success).toBe(true);
        if (first.success && second.success) {
            expect(second.data).toEqual(first.data);
        }
        expect(fetchSpy).not.toHaveBeenCalled();

        stubFetch(async (input) => {
            const url = input.toString();
            if (url === "https://www.twitch.tv/videos/9999") {
                return new Response('clientId = "vod-client-id"', { status: 200 });
            }
            return Response.json({
                data: {
                    videoPlaybackAccessToken: { value: "tok", signature: "sig" },
                },
            });
        });
        const missingDuration = await sendBackgroundMessage("estimateMedia", {
            kind: "platform",
            url: "https://www.twitch.tv/videos/9999",
        });
        expect(missingDuration).toEqual({
            success: false,
            message: "Failed to get Twitch VOD duration",
            errorCode: "unavailable",
        });
    });

    test("routes Kick live and VOD URLs through estimateMedia for success and errors", async () => {
        ensureRpcRouterAttached();

        stubFetch(async (input) => {
            const url = input.toString();
            if (url === "https://kick.com/xqc") {
                return new Response('{"vod_id":"stream-1"}', { status: 200 });
            }
            if (url === "https://web.kick.com/api/v1/stream/stream-1/playback") {
                return Response.json({
                    playback_url: { live: "https://cdn.kick.example/master.m3u8" },
                });
            }
            if (url === "https://kick.com/xqc/videos/12345678-1234-1234-1234-123456789abc") {
                const videoObject = {
                    "@type": "VideoObject",
                    contentUrl: "https://cdn.kick.example/master.m3u8",
                    duration: "PT2M",
                };
                return new Response(
                    `<script type="application/ld+json">${JSON.stringify(videoObject)}</script>`,
                    { status: 200 },
                );
            }
            if (url === "https://cdn.kick.example/master.m3u8") {
                return new Response(TWITCH_MASTER_M3U8, { status: 200 });
            }
            return new Response("Not found", { status: 404 });
        });

        const live = await sendBackgroundMessage("estimateMedia", {
            kind: "platform",
            url: "https://kick.com/xqc",
            isFromPopup: false,
        });
        expect(live.success).toBe(true);
        if (live.success) {
            expect(live.data).toMatchObject({
                platform: "kick",
                contentType: "live",
                channelName: "xqc",
            });
        }

        const vod = await sendBackgroundMessage("estimateMedia", {
            kind: "platform",
            url: "https://kick.com/xqc/videos/12345678-1234-1234-1234-123456789abc",
        });
        expect(vod.success).toBe(true);
        if (vod.success) {
            expect(vod.data).toMatchObject({
                platform: "kick",
                contentType: "vod",
                durationSeconds: 120,
            });
        }

        const channelless = await sendBackgroundMessage("estimateMedia", {
            kind: "platform",
            url: "https://kick.com/video/99999999-1234-1234-1234-123456789abc",
        });
        expect(channelless).toMatchObject({ success: false, errorCode: "unsupported_url" });

        stubFetch(async () => new Response("<html>offline</html>", { status: 200 }));
        const liveErr = await sendBackgroundMessage("estimateMedia", {
            kind: "platform",
            url: "https://kick.com/offline",
            isFromPopup: false,
        });
        expect(liveErr).toEqual({
            success: false,
            message: "Failed to extract stream ID from the page",
            errorCode: "stream_offline",
        });
    });

    test("aborting a request stops its download without affecting another request", async () => {
        ensureRpcRouterAttached();
        const cancelledDownload = Promise.withResolvers<AbortSignal>();
        const otherDownload = Promise.withResolvers<AbortSignal>();
        stubFetch((url, init) => {
            const isCancelled = url.toString().endsWith("cancelled01");
            (isCancelled ? cancelledDownload : otherDownload).resolve(init!.signal!);
            return new Promise<Response>(() => {});
        });
        const request = new AbortController();

        const cancelled = requestMediaEstimate("https://www.youtube.com/watch?v=cancelled01", {
            signal: request.signal,
        });
        void requestMediaEstimate("https://www.youtube.com/watch?v=untouched01", {
            signal: new AbortController().signal,
        });
        const cancelledSignal = await cancelledDownload.promise;
        const otherSignal = await otherDownload.promise;
        request.abort();

        await expect(cancelled).rejects.toBeInstanceOf(MediaEstimateError);
        expect(cancelledSignal.aborted).toBe(true);
        expect(otherSignal.aborted).toBe(false);
    });
});
