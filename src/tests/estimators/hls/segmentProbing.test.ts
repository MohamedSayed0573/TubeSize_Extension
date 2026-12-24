import { describe, expect, test } from "bun:test";

import { resolveHlsStreams } from "@/entrypoints/background/media/hls";

import { effectTest, runThroughWaits } from "../../effectTest";
import { stubFetch } from "../../fetchStub";
import { buildMasterM3u8, buildMediaPlaylist, liveSegments, MASTER_URL } from "./helpers";

describe("resolveHlsStreams segment probing", () => {
    test(
        "computes bytes/sec from 206 Content-Range segment probes sorted by resolution descending without refetching the first media playlist",
        effectTest(function* () {
            const master = buildMasterM3u8([
                { height: 480, bandwidth: 1_600_000, uri: "https://cdn.example.com/480p.m3u8" },
                { height: 1080, bandwidth: 6_400_000, uri: "https://cdn.example.com/1080p.m3u8" },
            ]);
            const playlist1080 = buildMediaPlaylist(liveSegments("1080p", 5, 2));
            const playlist480 = buildMediaPlaylist(liveSegments("480p", 4, 2.5));
            const requestedRanges: string[] = [];
            const playlistFetches: string[] = [];

            stubFetch((input, init) => {
                const url = input.toString();
                if (url === MASTER_URL) return new Response(master, { status: 200 });
                if (url === "https://cdn.example.com/1080p.m3u8") {
                    playlistFetches.push(url);
                    return new Response(playlist1080, { status: 200 });
                }
                if (url === "https://cdn.example.com/480p.m3u8") {
                    playlistFetches.push(url);
                    return new Response(playlist480, { status: 200 });
                }
                if (url.includes("/1080p/seg-")) {
                    requestedRanges.push(new Headers(init?.headers).get("range") ?? "");
                    return new Response("x", {
                        status: 206,
                        headers: { "content-range": "bytes 0-0/1200000" },
                    });
                }
                if (url.includes("/480p/seg-")) {
                    requestedRanges.push(new Headers(init?.headers).get("range") ?? "");
                    return new Response("x", {
                        status: 206,
                        headers: { "content-range": "bytes 0-0/500000" },
                    });
                }
                return new Response("Not found", { status: 404 });
            });

            const result = yield* resolveHlsStreams(MASTER_URL, { sampleSegments: true });

            expect(result).toEqual([
                { kind: "live", resolution: 1080, sizePerSecondBytes: 600_000 },
                { kind: "live", resolution: 480, sizePerSecondBytes: 200_000 },
            ]);
            expect(playlistFetches).toEqual([
                "https://cdn.example.com/480p.m3u8",
                "https://cdn.example.com/1080p.m3u8",
            ]);
            expect(requestedRanges).toHaveLength(9);
            expect(requestedRanges.every((range) => range === "bytes=0-0")).toBe(true);
        }),
    );

    test(
        "samples at most 10 live segments and ignores non-live ad segments in the playlist",
        effectTest(function* () {
            const master = buildMasterM3u8([
                { height: 720, bandwidth: 3_200_000, uri: "https://cdn.example.com/720p.m3u8" },
            ]);
            const playlist = buildMediaPlaylist([
                { duration: 2, title: "Amazon", uri: "https://cdn.example.com/720p/ad-0.ts" },
                ...liveSegments("720p", 12, 2),
            ]);

            const probedUrls: string[] = [];
            stubFetch((input) => {
                const url = input.toString();
                if (url === MASTER_URL) return new Response(master, { status: 200 });
                if (url.endsWith("720p.m3u8")) return new Response(playlist, { status: 200 });
                probedUrls.push(url);
                const bytes =
                    url.includes("seg-10") || url.includes("seg-11") ? 9_999_999 : 800_000;
                return new Response("x", {
                    status: 206,
                    headers: { "content-range": `bytes 0-0/${bytes}` },
                });
            });

            const result = yield* resolveHlsStreams(MASTER_URL, { sampleSegments: true });

            expect(result).toEqual([
                { kind: "live", resolution: 720, sizePerSecondBytes: 400_000 },
            ]);
            expect(probedUrls).toHaveLength(10);
            expect(probedUrls.some((url) => url.includes("ad-0"))).toBe(false);
            expect(probedUrls.some((url) => url.includes("seg-10"))).toBe(false);
        }),
    );

    test(
        "falls back to Master M3U8 BANDWIDTH without probing segments when fewer than 4 live segments exist",
        effectTest(function* () {
            const master = buildMasterM3u8([
                { height: 720, bandwidth: 2_400_000, uri: "https://cdn.example.com/720p.m3u8" },
                { height: 1080, bandwidth: 4_800_000, uri: "https://cdn.example.com/1080p.m3u8" },
            ]);
            const adPlaylist = buildMediaPlaylist([
                ...liveSegments("720p", 3, 2),
                { duration: 5, title: "Amazon", uri: "https://cdn.example.com/720p/ad-1.ts" },
                { duration: 5, title: "Amazon", uri: "https://cdn.example.com/720p/ad-2.ts" },
            ]);

            const requestedUrls: string[] = [];
            stubFetch((input) => {
                const url = input.toString();
                requestedUrls.push(url);
                if (url === MASTER_URL) return new Response(master, { status: 200 });
                return new Response(adPlaylist, { status: 200 });
            });

            const result = yield* resolveHlsStreams(MASTER_URL, { sampleSegments: true });

            expect(result).toEqual([
                { kind: "live", resolution: 1080, sizePerSecondBytes: 600_000 },
                { kind: "live", resolution: 720, sizePerSecondBytes: 300_000 },
            ]);
            expect(requestedUrls.some((url) => url.endsWith(".ts"))).toBe(false);
        }),
    );

    test(
        "falls back per-resolution to Master M3U8 BANDWIDTH when segment probes fail or lack usable sizes",
        effectTest(function* () {
            const master = buildMasterM3u8([
                { height: 1080, bandwidth: 8_000_000, uri: "https://cdn.example.com/1080p.m3u8" },
                { height: 720, bandwidth: 3_200_000, uri: "https://cdn.example.com/720p.m3u8" },
            ]);
            const playlist1080 = buildMediaPlaylist(liveSegments("1080p", 4, 2));
            const playlist720 = buildMediaPlaylist(liveSegments("720p", 4, 2));

            stubFetch((input) => {
                const url = input.toString();
                if (url === MASTER_URL) return new Response(master, { status: 200 });
                if (url.endsWith("1080p.m3u8")) return new Response(playlist1080, { status: 200 });
                if (url.endsWith("720p.m3u8")) return new Response(playlist720, { status: 200 });
                if (url.includes("/1080p/seg-")) {
                    return new Response("x", {
                        status: 206,
                        headers: { "content-range": "bytes 0-0/*" },
                    });
                }
                return new Response("x", {
                    status: 200,
                    headers: { "content-length": "700000" },
                });
            });

            const result = yield* resolveHlsStreams(MASTER_URL, { sampleSegments: true });

            expect(result).toEqual([
                { kind: "live", resolution: 1080, sizePerSecondBytes: 1_000_000 },
                { kind: "live", resolution: 720, sizePerSecondBytes: 350_000 },
            ]);
        }),
    );

    test(
        "falls back to BANDWIDTH when surviving valid segment duration is below 4 seconds or a secondary media playlist fails",
        effectTest(function* () {
            const master = buildMasterM3u8([
                { height: 720, bandwidth: 4_000_000, uri: "https://cdn.example.com/720p.m3u8" },
                { height: 480, bandwidth: 1_600_000, uri: "https://cdn.example.com/480p.m3u8" },
            ]);
            const playlist = buildMediaPlaylist(liveSegments("720p", 4, 2));

            stubFetch((input) => {
                const url = input.toString();
                if (url === MASTER_URL) return new Response(master, { status: 200 });
                if (url.endsWith("720p.m3u8")) return new Response(playlist, { status: 200 });
                if (url.endsWith("480p.m3u8")) return new Response("Forbidden", { status: 403 });
                if (url.endsWith("seg-0.ts")) {
                    return new Response("x", {
                        status: 206,
                        headers: { "content-range": "bytes 0-0/900000" },
                    });
                }
                return new Response("Not found", { status: 404 });
            });

            const result = yield* resolveHlsStreams(MASTER_URL, { sampleSegments: true });

            expect(result).toEqual([
                { kind: "live", resolution: 720, sizePerSecondBytes: 500_000 },
                { kind: "live", resolution: 480, sizePerSecondBytes: 200_000 },
            ]);
        }),
    );

    test(
        "falls back to Master M3U8 BANDWIDTH when the first media playlist fetch fails",
        effectTest(function* () {
            const master = buildMasterM3u8([
                { height: 1080, bandwidth: 6_400_000, uri: "https://cdn.example.com/1080p.m3u8" },
                { height: 720, bandwidth: 3_200_000, uri: "https://cdn.example.com/720p.m3u8" },
            ]);

            const requestedUrls: string[] = [];
            stubFetch((input) => {
                const url = input.toString();
                requestedUrls.push(url);
                if (url === MASTER_URL) return new Response(master, { status: 200 });
                if (url.endsWith("1080p.m3u8")) return new Response("Forbidden", { status: 403 });
                return new Response("Not found", { status: 404 });
            });

            const forbiddenResult = yield* resolveHlsStreams(MASTER_URL, { sampleSegments: true });

            expect(forbiddenResult).toEqual([
                { kind: "live", resolution: 1080, sizePerSecondBytes: 800_000 },
                { kind: "live", resolution: 720, sizePerSecondBytes: 400_000 },
            ]);
            expect(requestedUrls.some((url) => url.endsWith(".ts"))).toBe(false);

            stubFetch((input) => {
                if (input.toString() === MASTER_URL) return new Response(master, { status: 200 });
                throw new Error("Network failure");
            });

            const networkErrorResult = yield* runThroughWaits(
                resolveHlsStreams(MASTER_URL, { sampleSegments: true }),
            );

            expect(networkErrorResult).toEqual([
                { kind: "live", resolution: 1080, sizePerSecondBytes: 800_000 },
                { kind: "live", resolution: 720, sizePerSecondBytes: 400_000 },
            ]);
        }),
    );

    test(
        "keeps valid segment samples when one segment probe rejects on body.cancel()",
        effectTest(function* () {
            const master = [
                "#EXTM3U",
                "#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080",
                "https://cdn.example.com/1080p.m3u8",
            ].join("\n");
            const media = [
                "#EXTM3U",
                "#EXT-X-VERSION:3",
                "#EXT-X-TARGETDURATION:2",
                "#EXTINF:2,live",
                "https://cdn.example.com/seg-0.ts",
                "#EXTINF:2,live",
                "https://cdn.example.com/seg-1.ts",
                "#EXTINF:2,live",
                "https://cdn.example.com/seg-2.ts",
                "#EXTINF:2,live",
                "https://cdn.example.com/seg-3.ts",
            ].join("\n");

            stubFetch((input) => {
                const url = input.toString();
                if (url === MASTER_URL) return new Response(master, { status: 200 });
                if (url === "https://cdn.example.com/1080p.m3u8") {
                    return new Response(media, { status: 200 });
                }
                if (url === "https://cdn.example.com/seg-0.ts") {
                    const body = new ReadableStream({
                        cancel() {
                            return Promise.reject(new Error("cancel failed"));
                        },
                    });
                    return new Response(body, {
                        status: 206,
                        headers: { "content-range": "bytes 0-0/1000000" },
                    });
                }
                return new Response("x", {
                    status: 206,
                    headers: { "content-range": "bytes 0-0/1000000" },
                });
            });

            const sampled = yield* resolveHlsStreams(MASTER_URL, { sampleSegments: true });
            expect(sampled).toEqual([
                { kind: "live", resolution: 1080, sizePerSecondBytes: 500_000 },
            ]);
        }),
    );
});
