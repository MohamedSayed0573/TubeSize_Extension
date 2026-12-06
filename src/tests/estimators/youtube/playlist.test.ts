import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { LiveMediaEstimate, VodMediaEstimate } from "@app-types/platforms.types";
import { clearMediaCache, saveMediaCache, savePlaylistManifestCache } from "@lib/mediaCache";
import { MediaEstimateError } from "@lib/mediaEstimateError";
import {
    observePlaylistEstimate,
    type PlaylistTransport,
    projectPlaylistFormats,
    requestPlaylistEstimate,
} from "@lib/playlistEstimate";
import {
    aggregatePlaylistFormats,
    createLiveYoutubePlaylistSource,
    parseYoutubePlaylistContinuation,
    parseYoutubePlaylistHtml,
    type PlaylistPage,
    type YoutubePlaylistSourcePort,
} from "@lib/youtubePlaylist";

import {
    createPlaylistEstimator,
    type PlaylistEstimator,
} from "@/entrypoints/background/estimatePlaylist";

function makeVod(
    title: string,
    durationSeconds: number,
    tiers: Array<{ resolution: number; sizeBytes: number }>,
    audio?: { sizeBytes: number; codec?: "opus" | "aac" },
): VodMediaEstimate {
    return {
        platform: "youtube",
        contentType: "vod",
        title,
        durationSeconds,
        formats: tiers.map((tier) => ({
            kind: "vod" as const,
            resolution: tier.resolution,
            sizeBytes: tier.sizeBytes,
            sizePerSecondBytes: tier.sizeBytes / durationSeconds,
        })),
        ...(audio
            ? {
                  audio: {
                      formatId: 251,
                      codec: audio.codec ?? "opus",
                      sizeBytes: audio.sizeBytes,
                      bytesPerSecond: audio.sizeBytes / durationSeconds,
                      itags: [],
                  },
              }
            : undefined),
    };
}

function wrapBrowseHtml(sectionContents: unknown[], extra: Record<string, unknown> = {}): string {
    const ytInitialData = {
        ...extra,
        contents: {
            twoColumnBrowseResultsRenderer: {
                tabs: [
                    {
                        tabRenderer: {
                            content: {
                                sectionListRenderer: {
                                    contents: [
                                        { itemSectionRenderer: { contents: sectionContents } },
                                    ],
                                },
                            },
                        },
                    },
                ],
            },
        },
    };
    return `<script>var ytInitialData = ${JSON.stringify(ytInitialData)};</script>`;
}

function makeInProcessTransport(estimator: PlaylistEstimator): PlaylistTransport {
    return async (message) => {
        try {
            return { success: true, data: await estimator.handle(message) };
        } catch (err) {
            return {
                success: false,
                message: err instanceof Error ? err.message : String(err),
                errorCode: err instanceof MediaEstimateError ? err.code : "unknown",
            };
        }
    };
}

describe("youtubePlaylist pure parsing & aggregation", () => {
    test("parses legacy playlistVideoRenderer items, live/unplayable markers, title, continuation, and ytcfg", () => {
        const html =
            `<script>ytcfg.set({"INNERTUBE_API_KEY":"key-123","INNERTUBE_CLIENT_VERSION":"2.2026","VISITOR_DATA":"vis-1"});</script>` +
            wrapBrowseHtml(
                [
                    {
                        playlistVideoListRenderer: {
                            playlistId: "PLsys000001",
                            contents: [
                                {
                                    playlistVideoRenderer: {
                                        videoId: "vid00000001",
                                        isPlayable: true,
                                    },
                                },
                                {
                                    playlistVideoRenderer: {
                                        videoId: "vid00000002",
                                        isPlayable: false,
                                    },
                                },
                                {
                                    playlistVideoRenderer: {
                                        videoId: "vid00000003",
                                        thumbnailOverlays: [
                                            {
                                                thumbnailOverlayTimeStatusRenderer: {
                                                    style: "LIVE",
                                                },
                                            },
                                        ],
                                    },
                                },
                                {
                                    continuationItemRenderer: {
                                        continuationEndpoint: {
                                            continuationCommand: { token: "tok-page-2" },
                                        },
                                    },
                                },
                            ],
                        },
                    },
                ],
                { metadata: { playlistMetadataRenderer: { title: "Systems Course" } } },
            );

        const page = parseYoutubePlaylistHtml(html, "PLsys000001");
        expect(page).toEqual({
            title: "Systems Course",
            continuationToken: "tok-page-2",
            innertubeKey: "key-123",
            clientVersion: "2.2026",
            visitorData: "vis-1",
            items: [
                { videoId: "vid00000001" },
                { videoId: "vid00000002", isPlayable: false },
                { videoId: "vid00000003", isLive: true },
            ],
        });
    });

    test("classifies private and nonexistent playlist alerts into canonical MediaEstimateError codes", () => {
        const privateHtml = `<script>var ytInitialData = ${JSON.stringify({
            alerts: [{ alertRenderer: { text: { simpleText: "This playlist is private." } } }],
        })};</script>`;
        expect(() => parseYoutubePlaylistHtml(privateHtml, "PLpriv01")).toThrow(MediaEstimateError);

        const missingHtml = `<script>var ytInitialData = ${JSON.stringify({
            alerts: [{ alertRenderer: { text: { simpleText: "The playlist does not exist." } } }],
        })};</script>`;
        try {
            parseYoutubePlaylistHtml(missingHtml, "PLmissing1");
        } catch (err) {
            expect(err).toBeInstanceOf(MediaEstimateError);
            expect((err as MediaEstimateError).code).toBe("unavailable");
        }
    });

    test("parses modern lockupViewModel playlists and continuationItemViewModel tokens", () => {
        const html = wrapBrowseHtml(
            [
                {
                    lockupViewModel: {
                        contentId: "_T0ImpXhRSs",
                        contentType: "LOCKUP_CONTENT_TYPE_VIDEO",
                        rendererContext: {
                            commandContext: {
                                onTap: {
                                    innertubeCommand: {
                                        watchEndpoint: {
                                            videoId: "_T0ImpXhRSs",
                                            playlistId: "PLDnvDSKsy8IE",
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
                {
                    lockupViewModel: {
                        contentId: "XG4MTf0npL0",
                        contentType: "LOCKUP_CONTENT_TYPE_VIDEO",
                        contentImage: {
                            thumbnailViewModel: {
                                overlays: [
                                    {
                                        thumbnailBottomOverlayViewModel: {
                                            badges: [
                                                {
                                                    thumbnailBadgeViewModel: {
                                                        badgeStyle:
                                                            "THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE",
                                                    },
                                                },
                                            ],
                                        },
                                    },
                                ],
                            },
                        },
                    },
                },
                {
                    continuationItemViewModel: {
                        continuationCommand: {
                            innertubeCommand: { continuationCommand: { token: "tok-modern-2" } },
                        },
                    },
                },
            ],
            { header: { pageHeaderRenderer: { pageTitle: "Modern Playlist" } } },
        );

        expect(parseYoutubePlaylistHtml(html, "PLDnvDSKsy8IE")).toEqual({
            title: "Modern Playlist",
            continuationToken: "tok-modern-2",
            items: [{ videoId: "_T0ImpXhRSs" }, { videoId: "XG4MTf0npL0", isLive: true }],
        });

        expect(
            parseYoutubePlaylistContinuation({
                onResponseReceivedActions: [
                    {
                        appendContinuationItemsAction: {
                            continuationItems: [
                                {
                                    lockupViewModel: {
                                        contentId: "edvaF75vOOs",
                                        contentType: "LOCKUP_CONTENT_TYPE_VIDEO",
                                    },
                                },
                                {
                                    continuationItemViewModel: {
                                        continuationCommand: {
                                            innertubeCommand: {
                                                continuationCommand: { token: "tok-modern-3" },
                                            },
                                        },
                                    },
                                },
                            ],
                        },
                    },
                ],
            }),
        ).toEqual({
            items: [{ videoId: "edvaF75vOOs" }],
            continuationToken: "tok-modern-3",
        });
    });

    test("aggregates mixed-resolution videos strictly without ceiling fallback and scopes per-tier audio and duration", () => {
        const vod1 = makeVod(
            "V1",
            600,
            [
                { resolution: 1080, sizeBytes: 100_000_000 },
                { resolution: 720, sizeBytes: 50_000_000 },
            ],
            { sizeBytes: 10_000_000 },
        );
        const vod2 = makeVod(
            "V2",
            400,
            [
                { resolution: 720, sizeBytes: 40_000_000 },
                { resolution: 480, sizeBytes: 20_000_000 },
            ],
            { sizeBytes: 5_000_000 },
        );

        const aggregated = aggregatePlaylistFormats(
            [{ videoId: "vid00000001" }, { videoId: "vid00000002" }],
            new Map([
                ["vid00000001", vod1],
                ["vid00000002", vod2],
            ]),
        );

        expect(aggregated).toEqual({
            estimatedCount: 2,
            durationSeconds: 1000,
            hasAudio: true,
            formats: [
                {
                    resolution: 1080,
                    videoCount: 1,
                    videoSizeBytes: 100_000_000,
                    audioSizeBytes: 10_000_000,
                    durationSeconds: 600,
                },
                {
                    resolution: 720,
                    videoCount: 2,
                    videoSizeBytes: 90_000_000,
                    audioSizeBytes: 15_000_000,
                    durationSeconds: 1000,
                },
                {
                    resolution: 480,
                    videoCount: 1,
                    videoSizeBytes: 20_000_000,
                    audioSizeBytes: 5_000_000,
                    durationSeconds: 400,
                },
            ],
        });

        const withAudio = projectPlaylistFormats(aggregated.formats, { includeAudio: true });
        expect(withAudio.map((f) => f.sizeBytes)).toEqual([110_000_000, 105_000_000, 25_000_000]);
        expect(withAudio[0]?.sizePerSecondBytes).toBeCloseTo(110_000_000 / 600);

        const videoOnly = projectPlaylistFormats(aggregated.formats, { includeAudio: false });
        expect(videoOnly.map((f) => f.sizeBytes)).toEqual([100_000_000, 90_000_000, 20_000_000]);
    });
});

describe("createPlaylistEstimator + playlistEstimate client seam", () => {
    let estimator: PlaylistEstimator | undefined;

    beforeEach(async () => {
        await clearMediaCache();
    });

    afterEach(async () => {
        estimator?.dispose();
        estimator = undefined;
        await clearMediaCache();
    });

    test("intent: peek returns idle cold with zero fetches and hydrates immediately when caches are warm", async () => {
        const vod1 = makeVod("V1", 100, [{ resolution: 1080, sizeBytes: 10_000_000 }], {
            sizeBytes: 1_000_000,
        });
        const vod2 = makeVod("V2", 200, [{ resolution: 1080, sizeBytes: 20_000_000 }], {
            sizeBytes: 2_000_000,
        });

        let fetches = 0;
        const source: YoutubePlaylistSourcePort = {
            async fetchFirstPage(): Promise<PlaylistPage> {
                fetches++;
                return { title: "Warm Course", items: [{ videoId: "vid00000001" }] };
            },
            async fetchContinuationPage() {
                return { items: [] };
            },
            async estimateVideo() {
                fetches++;
                throw new Error("should not fetch");
            },
        };

        estimator = createPlaylistEstimator({ source });
        const transport = makeInProcessTransport(estimator);
        const url = "https://www.youtube.com/playlist?list=PLwarm000001";

        expect((await requestPlaylistEstimate(url, { intent: "peek", transport })).status).toBe(
            "idle",
        );
        expect(fetches).toBe(0);

        await savePlaylistManifestCache("PLwarm000001", {
            playlistId: "PLwarm000001",
            title: "Warm Course",
            truncated: false,
            items: [{ videoId: "vid00000001" }, { videoId: "vid00000002" }],
        });
        await saveMediaCache("youtube", "vid00000001", vod1, 600);
        await saveMediaCache("youtube", "vid00000002", vod2, 600);

        const warmPeek = await requestPlaylistEstimate(url, { intent: "peek", transport });
        expect(warmPeek.status).toBe("complete");
        expect(warmPeek.title).toBe("Warm Course");
        expect(warmPeek.formats[0]?.videoSizeBytes).toBe(30_000_000);
        expect(warmPeek.formats[0]?.audioSizeBytes).toBe(3_000_000);
        expect(fetches).toBe(0);
    });

    test("paginates continuations up to maxItems, skips unavailable/live items, and progresses via observePlaylistEstimate", async () => {
        const liveEstimate: LiveMediaEstimate = {
            platform: "youtube",
            contentType: "live",
            formats: [{ kind: "live", resolution: 1080, sizePerSecondBytes: 500_000 }],
        };

        const source: YoutubePlaylistSourcePort = {
            async fetchFirstPage() {
                return {
                    title: "Paginated Course",
                    innertubeKey: "k",
                    clientVersion: "2.0",
                    continuationToken: "p2",
                    items: [{ videoId: "vid00000001" }, { videoId: "vid00000002" }],
                };
            },
            async fetchContinuationPage() {
                return {
                    items: [
                        { videoId: "vid00000003" },
                        { videoId: "vid00000004" },
                        { videoId: "vid00000005" },
                    ],
                };
            },
            async estimateVideo(mediaId) {
                await Promise.resolve();
                if (mediaId === "vid00000002") {
                    throw new MediaEstimateError("members_only", "Members only");
                }
                if (mediaId === "vid00000003") return liveEstimate;
                return makeVod(mediaId, 100, [{ resolution: 720, sizeBytes: 25_000_000 }]);
            },
        };

        estimator = createPlaylistEstimator({ source, maxItems: 4, pollIntervalMs: 50 });
        const snapshots: number[] = [];
        const finalSnapshot = await observePlaylistEstimate(
            "https://www.youtube.com/playlist?list=PLpaged00001",
            (snap) => snapshots.push(snap.counts.estimated),
            { signal: new AbortController().signal, transport: makeInProcessTransport(estimator) },
        );

        expect(snapshots.length).toBeGreaterThanOrEqual(1);
        expect(finalSnapshot?.status).toBe("complete");
        expect(finalSnapshot?.counts).toEqual({
            discovered: 4,
            estimated: 2,
            skipped: 2,
            truncated: true,
        });
        expect(finalSnapshot?.formats[0]?.videoSizeBytes).toBe(50_000_000);
    });

    test("gracefully keeps first-page items with truncated=true when continuation fails", async () => {
        const source: YoutubePlaylistSourcePort = {
            async fetchFirstPage() {
                return {
                    title: "Large Playlist",
                    innertubeKey: "k",
                    clientVersion: "2.0",
                    continuationToken: "p2",
                    items: [{ videoId: "vid00000001" }, { videoId: "vid00000002" }],
                };
            },
            async fetchContinuationPage() {
                throw new MediaEstimateError("restricted_content", "HTTP 403");
            },
            async estimateVideo(mediaId) {
                return makeVod(mediaId, 100, [{ resolution: 720, sizeBytes: 10_000_000 }]);
            },
        };

        estimator = createPlaylistEstimator({ source, pollIntervalMs: 50 });
        const finalSnapshot = await observePlaylistEstimate(
            "https://www.youtube.com/playlist?list=PLlarge00001",
            () => {},
            { signal: new AbortController().signal, transport: makeInProcessTransport(estimator) },
        );

        expect(finalSnapshot?.status).toBe("complete");
        expect(finalSnapshot?.counts).toEqual({
            discovered: 2,
            estimated: 2,
            skipped: 0,
            truncated: true,
        });
    });

    test("pauses on HTTP 429 rate_limited preserving partial totals and completes after intent: resume", async () => {
        let shouldRateLimit = true;
        const source: YoutubePlaylistSourcePort = {
            async fetchFirstPage() {
                return {
                    title: "Rate Limited Playlist",
                    items: [{ videoId: "vid00000001" }, { videoId: "vid00000002" }],
                };
            },
            async fetchContinuationPage() {
                return { items: [] };
            },
            async estimateVideo(mediaId) {
                if (mediaId === "vid00000002" && shouldRateLimit) {
                    throw new MediaEstimateError("rate_limited", "HTTP 429");
                }
                return makeVod(mediaId, 100, [{ resolution: 720, sizeBytes: 15_000_000 }]);
            },
        };

        estimator = createPlaylistEstimator({ source, concurrency: 1, pollIntervalMs: 50 });
        const transport = makeInProcessTransport(estimator);
        const url = "https://www.youtube.com/playlist?list=PLrate000001";

        const paused = await observePlaylistEstimate(url, () => {}, {
            signal: new AbortController().signal,
            transport,
        });
        expect(paused?.status).toBe("paused_rate_limited");
        expect(paused?.counts.estimated).toBe(1);
        expect(paused?.formats[0]?.videoSizeBytes).toBe(15_000_000);

        shouldRateLimit = false;
        const resumed = await observePlaylistEstimate(url, () => {}, {
            signal: new AbortController().signal,
            intent: "resume",
            transport,
        });
        expect(resumed?.status).toBe("complete");
        expect(resumed?.counts.estimated).toBe(2);
        expect(resumed?.formats[0]?.videoSizeBytes).toBe(30_000_000);
    });

    test("rejects /watch?v=...&list=... URLs and delegates continuation pages to fetchContinuationJson", async () => {
        estimator = createPlaylistEstimator();
        await expect(
            requestPlaylistEstimate(
                "https://www.youtube.com/watch?v=I82j7AzMU80&list=PLcourse00001&index=2",
                { transport: makeInProcessTransport(estimator) },
            ),
        ).rejects.toThrow(MediaEstimateError);

        const calls: Array<{ token: string; tabId?: number }> = [];
        const source = createLiveYoutubePlaylistSource({
            async fetchContinuationJson(continuation, tabId) {
                calls.push({ token: continuation.token, tabId });
                return {
                    onResponseReceivedActions: [
                        {
                            appendContinuationItemsAction: {
                                continuationItems: [
                                    { playlistVideoRenderer: { videoId: "vid00000101" } },
                                ],
                            },
                        },
                    ],
                };
            },
        });

        const page = await source.fetchContinuationPage(
            { token: "tok-2", innertubeKey: "k", clientVersion: "2.0" },
            { signal: new AbortController().signal, tabId: 42 },
        );
        expect(calls).toEqual([{ token: "tok-2", tabId: 42 }]);
        expect(page.items).toEqual([{ videoId: "vid00000101" }]);
    });
});
