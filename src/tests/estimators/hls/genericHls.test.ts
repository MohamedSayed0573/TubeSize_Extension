import { describe, expect, test } from "bun:test";

import { Effect } from "effect";

import { estimateGenericHls } from "@/entrypoints/background/media/hls";

import { effectTest } from "../../effectTest";
import { stubFetch } from "../../fetchStub";

const ok = (body: string) => new Response(body, { status: 200 });
const range206 = (total: number) =>
    new Response(null, { status: 206, headers: { "content-range": `bytes 0-0/${total}` } });

function makeVod(segments: ReadonlyArray<[duration: number, uri: string]>): string {
    return [
        "#EXTM3U",
        "#EXT-X-PLAYLIST-TYPE:VOD",
        ...segments.map(([duration, uri]) => `#EXTINF:${duration},\n${uri}`),
        "#EXT-X-ENDLIST",
    ].join("\n");
}

function makeLongVod(prefix: string): string {
    return makeVod(Array.from({ length: 20 }, (_, i) => [5, `${prefix}-${i}.ts`]));
}

function makeByteRangeVod(initBytes: number, segBytes: readonly number[]): string {
    return [
        "#EXTM3U",
        "#EXT-X-VERSION:7",
        "#EXT-X-PLAYLIST-TYPE:VOD",
        `#EXT-X-MAP:URI="init.mp4",BYTERANGE="${initBytes}@0"`,
        ...segBytes.flatMap((len, idx) => [
            "#EXTINF:5.0,",
            `#EXT-X-BYTERANGE:${len}@${initBytes + idx * len}`,
            "media.mp4",
        ]),
        "#EXT-X-ENDLIST",
    ].join("\n");
}

describe("estimateGenericHls", () => {
    test(
        "uses AVERAGE-BANDWIDTH, deduplicates by resolution, and uses explicit duration for VOD",
        effectTest(function* () {
            const master = [
                "#EXTM3U",
                "#EXT-X-VERSION:4",
                "#EXT-X-STREAM-INF:BANDWIDTH=6000000,AVERAGE-BANDWIDTH=4000000,RESOLUTION=1920x1080",
                "1080p-low.m3u8",
                "#EXT-X-STREAM-INF:BANDWIDTH=8000000,AVERAGE-BANDWIDTH=4800000,RESOLUTION=1920x1080",
                "1080p-high.m3u8",
                "#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720",
                "720p.m3u8",
                "#EXT-X-STREAM-INF:BANDWIDTH=128000",
                "audio.m3u8",
            ].join("\n");

            stubFetch((input) =>
                ok(
                    input.toString() === "https://cdn.example.com/videos/master.m3u8"
                        ? master
                        : makeVod([[10, "seg0.ts"]]),
                ),
            );

            const result = yield* estimateGenericHls("https://cdn.example.com/videos/master.m3u8", {
                durationSeconds: 100,
                title: "Demo Stream",
            });

            expect(result).toEqual({
                platform: "generic",
                contentType: "vod",
                title: "Demo Stream",
                durationSeconds: 100,
                formats: [
                    {
                        kind: "vod",
                        resolution: 1080,
                        sizeBytes: 60_000_000,
                        sizePerSecondBytes: 600_000,
                    },
                    {
                        kind: "vod",
                        resolution: 720,
                        sizeBytes: 30_000_000,
                        sizePerSecondBytes: 300_000,
                    },
                ],
            });
        }),
    );

    test(
        "resolves relative variant playlist to detect VOD duration and falls back to live when open",
        effectTest(function* () {
            const master = [
                "#EXTM3U",
                "#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1280x720",
                "variants/720p.m3u8",
            ].join("\n");
            const vodVariant = makeVod([
                [6, "seg0.ts"],
                [4, "seg1.ts"],
            ]);

            const seenCredentials: Array<RequestCredentials | undefined> = [];
            stubFetch((input, init) => {
                seenCredentials.push(init?.credentials);
                const url = input.toString();
                if (url === "https://cdn.example.com/hls/master.m3u8") return ok(master);
                if (url === "https://cdn.example.com/hls/variants/720p.m3u8") return ok(vodVariant);
                return new Response("Not found", { status: 404 });
            });

            const vodEstimate = yield* estimateGenericHls(
                "https://cdn.example.com/hls/master.m3u8",
            );
            expect(seenCredentials).toEqual(["include", "include", "include", "include"]);
            expect(vodEstimate).toEqual({
                platform: "generic",
                contentType: "vod",
                durationSeconds: 10,
                formats: [
                    {
                        kind: "vod",
                        resolution: 720,
                        sizeBytes: 5_000_000,
                        sizePerSecondBytes: 500_000,
                    },
                ],
            });

            const liveVariant = [
                "#EXTM3U",
                "#EXTINF:2.0,",
                "seg0.ts",
                "#EXTINF:2.0,",
                "seg1.ts",
            ].join("\n");
            stubFetch((input) =>
                ok(
                    input.toString() === "https://cdn.example.com/hls/master.m3u8"
                        ? master
                        : liveVariant,
                ),
            );

            expect(
                yield* estimateGenericHls("https://cdn.example.com/hls/master.m3u8", {
                    durationSeconds: 300,
                }),
            ).toEqual({
                platform: "generic",
                contentType: "live",
                formats: [{ kind: "live", resolution: 720, sizePerSecondBytes: 500_000 }],
            });
        }),
    );

    test(
        "throws no_formats for empty or segment-only HLS playlists without master variants",
        effectTest(function* () {
            stubFetch(() => ok(makeVod([[4, "chunks/0.ts"]])));
            expect(
                yield* Effect.flip(estimateGenericHls("https://cdn.example.com/stream/index.m3u8")),
            ).toMatchObject({ name: "MediaEstimateError", code: "no_formats" });

            stubFetch(() => ok("#EXTM3U\n"));
            expect(
                yield* Effect.flip(estimateGenericHls("https://cdn.example.com/empty.m3u8")),
            ).toMatchObject({ name: "MediaEstimateError", code: "no_formats" });
        }),
    );

    test(
        "sizes #EXT-X-BYTERANGE VODs exactly from playlist byte ranges without probing segments",
        effectTest(function* () {
            const master = [
                "#EXTM3U",
                "#EXT-X-STREAM-INF:BANDWIDTH=10000000,AVERAGE-BANDWIDTH=10000000,RESOLUTION=1920x1080",
                "1080.m3u8",
                "#EXT-X-STREAM-INF:BANDWIDTH=5000000,AVERAGE-BANDWIDTH=3000000,RESOLUTION=1280x720",
                "720.m3u8",
            ].join("\n");
            const routes: Record<string, string> = {
                "https://cdn.example.com/br/master.m3u8": master,
                "https://cdn.example.com/br/1080.m3u8": makeByteRangeVod(1000, [500_000, 600_000]),
                "https://cdn.example.com/br/720.m3u8": makeByteRangeVod(800, [200_000, 300_000]),
            };

            const requestedUrls: string[] = [];
            stubFetch((input) => {
                const url = input.toString();
                requestedUrls.push(url);
                return routes[url]
                    ? ok(routes[url])
                    : new Response("Unexpected probe", { status: 500 });
            });

            const estimate = yield* estimateGenericHls("https://cdn.example.com/br/master.m3u8");
            expect(requestedUrls).toEqual(Object.keys(routes));
            expect(estimate).toEqual({
                platform: "generic",
                contentType: "vod",
                durationSeconds: 10,
                formats: [
                    {
                        kind: "vod",
                        resolution: 1080,
                        sizeBytes: 1_101_000,
                        sizePerSecondBytes: 110_100,
                    },
                    {
                        kind: "vod",
                        resolution: 720,
                        sizeBytes: 500_800,
                        sizePerSecondBytes: 50_080,
                    },
                ],
            });
        }),
    );

    test(
        "probes all segments for short VODs (even below 4s total) and handles partial or total probe failures",
        effectTest(function* () {
            const master = [
                "#EXTM3U",
                "#EXT-X-STREAM-INF:BANDWIDTH=8000000,AVERAGE-BANDWIDTH=8000000,RESOLUTION=1280x720",
                "720.m3u8",
            ].join("\n");

            const probeCredentials: Array<RequestCredentials | undefined> = [];
            stubFetch((input, init) => {
                const url = input.toString();
                if (url.endsWith("/master.m3u8")) return ok(master);
                if (url.endsWith("/720.m3u8")) {
                    return ok(
                        makeVod([
                            [1.5, "s0.ts"],
                            [1.5, "s1.ts"],
                        ]),
                    );
                }
                probeCredentials.push(init?.credentials);
                if (url.endsWith("s0.ts")) return range206(120_000);
                if (url.endsWith("s1.ts")) return range206(180_000);
                return new Response("Not found", { status: 404 });
            });

            const exactEstimate = yield* estimateGenericHls(
                "https://cdn.example.com/short/master.m3u8",
            );
            expect(probeCredentials).toEqual(["include", "include"]);
            expect(exactEstimate).toEqual({
                platform: "generic",
                contentType: "vod",
                durationSeconds: 3,
                formats: [
                    {
                        kind: "vod",
                        resolution: 720,
                        sizeBytes: 300_000,
                        sizePerSecondBytes: 100_000,
                    },
                ],
            });

            stubFetch((input) => {
                const url = input.toString();
                if (url.endsWith("/master.m3u8")) return ok(master);
                if (url.endsWith("/720.m3u8")) {
                    return ok(
                        makeVod([
                            [4, "p0.ts"],
                            [4, "p1.ts"],
                            [4, "p2.ts"],
                        ]),
                    );
                }
                if (url.endsWith("p0.ts")) return range206(400_000);
                if (url.endsWith("p1.ts")) return range206(600_000);
                return new Response("Gone", { status: 410 });
            });

            expect(yield* estimateGenericHls("https://cdn.example.com/short/master.m3u8")).toEqual({
                platform: "generic",
                contentType: "vod",
                durationSeconds: 12,
                formats: [
                    {
                        kind: "vod",
                        resolution: 720,
                        sizeBytes: 1_500_000,
                        sizePerSecondBytes: 125_000,
                    },
                ],
            });
        }),
    );

    test(
        "honest long multi-variant VODs use trusted AVERAGE-BANDWIDTH and skip secondary media fetches",
        effectTest(function* () {
            const master = [
                "#EXTM3U",
                "#EXT-X-STREAM-INF:BANDWIDTH=6000000,AVERAGE-BANDWIDTH=4000000,RESOLUTION=1920x1080",
                "1080.m3u8",
                "#EXT-X-STREAM-INF:BANDWIDTH=3000000,AVERAGE-BANDWIDTH=2000000,RESOLUTION=1280x720",
                "720.m3u8",
            ].join("\n");

            const requestedUrls: string[] = [];
            stubFetch((input) => {
                const url = input.toString();
                requestedUrls.push(url);
                if (url === "https://cdn.example.com/honest/master.m3u8") return ok(master);
                if (url === "https://cdn.example.com/honest/1080.m3u8")
                    return ok(makeLongVod("seg"));
                return new Response("Should not fetch", { status: 500 });
            });

            const estimate = yield* estimateGenericHls(
                "https://cdn.example.com/honest/master.m3u8",
            );
            expect(requestedUrls).toEqual([
                "https://cdn.example.com/honest/master.m3u8",
                "https://cdn.example.com/honest/1080.m3u8",
            ]);
            expect(estimate).toEqual({
                platform: "generic",
                contentType: "vod",
                durationSeconds: 100,
                formats: [
                    {
                        kind: "vod",
                        resolution: 1080,
                        sizeBytes: 50_000_000,
                        sizePerSecondBytes: 500_000,
                    },
                    {
                        kind: "vod",
                        resolution: 720,
                        sizeBytes: 25_000_000,
                        sizePerSecondBytes: 250_000,
                    },
                ],
            });
        }),
    );

    test(
        "samples interior segments for long VODs when BANDWIDTH === AVERAGE-BANDWIDTH and falls back if secondary playlist fails",
        effectTest(function* () {
            const master = [
                "#EXTM3U",
                "#EXT-X-STREAM-INF:BANDWIDTH=12000000,AVERAGE-BANDWIDTH=12000000,RESOLUTION=1920x1080",
                "1080.m3u8",
                "#EXT-X-STREAM-INF:BANDWIDTH=4000000,AVERAGE-BANDWIDTH=4000000,RESOLUTION=1280x720",
                "720.m3u8",
                "#EXT-X-STREAM-INF:BANDWIDTH=2000000,AVERAGE-BANDWIDTH=1600000,RESOLUTION=854x480",
                "480.m3u8",
            ].join("\n");

            const probedUrls: string[] = [];
            const probeCredentials: Array<RequestCredentials | undefined> = [];
            const fetchedPlaylists: string[] = [];

            stubFetch((input, init) => {
                const url = input.toString();
                if (url.endsWith("/master.m3u8")) return ok(master);
                if (url.endsWith("/1080.m3u8")) {
                    fetchedPlaylists.push(url);
                    return ok(makeLongVod("1080"));
                }
                if (url.endsWith("/720.m3u8")) {
                    fetchedPlaylists.push(url);
                    return new Response("Unavailable", { status: 404 });
                }
                if (url.endsWith("/480.m3u8")) {
                    fetchedPlaylists.push(url);
                    return ok(makeLongVod("480"));
                }
                if (url.includes("/vidara/1080-")) {
                    probedUrls.push(url);
                    probeCredentials.push(init?.credentials);
                    return range206(1_250_000);
                }
                return new Response("Not found", { status: 404 });
            });

            const estimate = yield* estimateGenericHls(
                "https://cdn.example.com/vidara/master.m3u8",
            );
            expect(fetchedPlaylists).toEqual([
                "https://cdn.example.com/vidara/1080.m3u8",
                "https://cdn.example.com/vidara/720.m3u8",
            ]);
            expect(probedUrls).toHaveLength(8);
            expect(probedUrls).not.toContain("https://cdn.example.com/vidara/1080-0.ts");
            expect(probedUrls).not.toContain("https://cdn.example.com/vidara/1080-19.ts");
            expect(probeCredentials.every((c) => c === "include")).toBe(true);
            expect(estimate).toEqual({
                platform: "generic",
                contentType: "vod",
                durationSeconds: 100,
                formats: [
                    {
                        kind: "vod",
                        resolution: 1080,
                        sizeBytes: 25_000_000,
                        sizePerSecondBytes: 250_000,
                    },
                    {
                        kind: "vod",
                        resolution: 720,
                        sizeBytes: 50_000_000,
                        sizePerSecondBytes: 500_000,
                    },
                    {
                        kind: "vod",
                        resolution: 480,
                        sizeBytes: 20_000_000,
                        sizePerSecondBytes: 200_000,
                    },
                ],
            });

            stubFetch((input) => {
                const url = input.toString();
                if (url.endsWith("/master.m3u8")) return ok(master);
                if (url.endsWith("/1080.m3u8")) return ok(makeLongVod("1080"));
                if (url.endsWith("/720.m3u8")) return ok(makeLongVod("720"));
                return new Response("Forbidden", { status: 403 });
            });

            const fallbackEstimate = yield* estimateGenericHls(
                "https://cdn.example.com/vidara/master.m3u8",
            );
            expect(fallbackEstimate.formats).toEqual([
                {
                    kind: "vod",
                    resolution: 1080,
                    sizeBytes: 150_000_000,
                    sizePerSecondBytes: 1_500_000,
                },
                {
                    kind: "vod",
                    resolution: 720,
                    sizeBytes: 50_000_000,
                    sizePerSecondBytes: 500_000,
                },
                {
                    kind: "vod",
                    resolution: 480,
                    sizeBytes: 20_000_000,
                    sizePerSecondBytes: 200_000,
                },
            ]);
        }),
    );

    test(
        "adds deduplicated EXT-X-MEDIA audio bytes to byte-sized variants and falls back when audio fails",
        effectTest(function* () {
            const master = [
                "#EXTM3U",
                '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="English",DEFAULT=YES,URI="audio.m3u8"',
                '#EXT-X-STREAM-INF:BANDWIDTH=8000000,AVERAGE-BANDWIDTH=8000000,RESOLUTION=1920x1080,AUDIO="aac"',
                "1080.m3u8",
                '#EXT-X-STREAM-INF:BANDWIDTH=4000000,AVERAGE-BANDWIDTH=4000000,RESOLUTION=1280x720,AUDIO="aac"',
                "720.m3u8",
            ].join("\n");

            let audioFetches = 0;
            stubFetch((input) => {
                const url = input.toString();
                if (url.endsWith("/master.m3u8")) return ok(master);
                if (url.endsWith("/1080.m3u8"))
                    return ok(makeByteRangeVod(1000, [500_000, 500_000]));
                if (url.endsWith("/720.m3u8")) return ok(makeByteRangeVod(500, [200_000, 300_000]));
                if (url.endsWith("/audio.m3u8")) {
                    audioFetches++;
                    return ok(makeByteRangeVod(200, [50_000, 50_000]));
                }
                return new Response("Not found", { status: 404 });
            });

            const estimate = yield* estimateGenericHls("https://cdn.example.com/av/master.m3u8");
            expect(audioFetches).toBe(1);
            expect(estimate).toEqual({
                platform: "generic",
                contentType: "vod",
                durationSeconds: 10,
                formats: [
                    {
                        kind: "vod",
                        resolution: 1080,
                        sizeBytes: 1_101_200,
                        sizePerSecondBytes: 110_120,
                    },
                    {
                        kind: "vod",
                        resolution: 720,
                        sizeBytes: 600_700,
                        sizePerSecondBytes: 60_070,
                    },
                ],
            });

            stubFetch((input) => {
                const url = input.toString();
                if (url.endsWith("/master.m3u8")) return ok(master);
                if (url.endsWith("/1080.m3u8"))
                    return ok(makeByteRangeVod(1000, [500_000, 500_000]));
                if (url.endsWith("/720.m3u8")) return ok(makeByteRangeVod(500, [200_000, 300_000]));
                return new Response("Unavailable", { status: 404 });
            });

            expect(
                (yield* estimateGenericHls("https://cdn.example.com/av/master.m3u8")).formats,
            ).toEqual([
                {
                    kind: "vod",
                    resolution: 1080,
                    sizeBytes: 10_000_000,
                    sizePerSecondBytes: 1_000_000,
                },
                {
                    kind: "vod",
                    resolution: 720,
                    sizeBytes: 5_000_000,
                    sizePerSecondBytes: 500_000,
                },
            ]);
        }),
    );

    test(
        "reuses known byte-range lengths in mixed playlists and omits credentials for cross-site segment probes",
        effectTest(function* () {
            const master = [
                "#EXTM3U",
                "#EXT-X-STREAM-INF:BANDWIDTH=8000000,AVERAGE-BANDWIDTH=8000000,RESOLUTION=1280x720",
                "720.m3u8",
            ].join("\n");
            const mixedPlaylist = [
                "#EXTM3U",
                "#EXT-X-PLAYLIST-TYPE:VOD",
                "#EXTINF:5.0,",
                "#EXT-X-BYTERANGE:100000@0",
                "shared.mp4",
                "#EXTINF:5.0,",
                "#EXT-X-BYTERANGE:150000@100000",
                "shared.mp4",
                "#EXTINF:5.0,",
                "https://other-host.test/seg2.ts",
                "#EXT-X-ENDLIST",
            ].join("\n");

            const probed: Array<{ url: string; credentials: RequestCredentials | undefined }> = [];
            stubFetch((input, init) => {
                const url = input.toString();
                if (url.endsWith("/master.m3u8")) return ok(master);
                if (url.endsWith("/720.m3u8")) return ok(mixedPlaylist);
                probed.push({ url, credentials: init?.credentials });
                if (url === "https://other-host.test/seg2.ts") return range206(200_000);
                return new Response("Unexpected probe", { status: 500 });
            });

            const estimate = yield* estimateGenericHls("https://cdn.example.com/mixed/master.m3u8");
            expect(probed).toEqual([
                { url: "https://other-host.test/seg2.ts", credentials: "omit" },
            ]);
            expect(estimate).toEqual({
                platform: "generic",
                contentType: "vod",
                durationSeconds: 15,
                formats: [
                    {
                        kind: "vod",
                        resolution: 720,
                        sizeBytes: 450_000,
                        sizePerSecondBytes: 30_000,
                    },
                ],
            });
        }),
    );
});
