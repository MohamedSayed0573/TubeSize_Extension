import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { LiveMediaEstimate, VodMediaEstimate } from "@app-types/platforms.types";
import { clearMediaCache, saveMediaCache } from "@lib/mediaCache";
import { MediaEstimateError } from "@lib/mediaEstimateError";
import { toVideoKey } from "@lib/platformUrl";
import {
    observePlaylistEstimate,
    type PlaylistTransport,
    requestPlaylistEstimate,
} from "@lib/playlistEstimate";
import {
    aggregatePlaylistBucket,
    parseYoutubePlaylistContinuation,
    parseYoutubePlaylistHtml,
    partitionRemainingItems,
    type PlaylistPage,
    type YoutubePlaylistSourcePort,
} from "@lib/youtubePlaylist";

import { addWatchHistory, clearDatabaseData } from "@/db";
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
    test("parses ytInitialData items, watched overlays, live markers, metadata, continuation, and ytcfg", () => {
        const ytInitialData = {
            metadata: { playlistMetadataRenderer: { title: "Systems Course" } },
            header: {
                playlistHeaderRenderer: {
                    title: { simpleText: "Systems Course" },
                    ownerText: { runs: [{ text: "Prof Channel" }] },
                    numVideosText: { runs: [{ text: "12 videos" }] },
                },
            },
            contents: {
                twoColumnBrowseResultsRenderer: {
                    tabs: [
                        {
                            tabRenderer: {
                                content: {
                                    sectionListRenderer: {
                                        contents: [
                                            {
                                                itemSectionRenderer: {
                                                    contents: [
                                                        {
                                                            playlistVideoListRenderer: {
                                                                playlistId: "PLsys000001",
                                                                contents: [
                                                                    {
                                                                        playlistVideoRenderer: {
                                                                            videoId: "vid00000001",
                                                                            isPlayable: true,
                                                                            thumbnailOverlays: [
                                                                                {
                                                                                    thumbnailOverlayResumePlaybackRenderer:
                                                                                        {
                                                                                            percentDurationWatched: 95,
                                                                                        },
                                                                                },
                                                                            ],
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
                                                                                    thumbnailOverlayTimeStatusRenderer:
                                                                                        {
                                                                                            style: "LIVE",
                                                                                        },
                                                                                },
                                                                            ],
                                                                        },
                                                                    },
                                                                    {
                                                                        continuationItemRenderer: {
                                                                            continuationEndpoint: {
                                                                                continuationCommand:
                                                                                    {
                                                                                        token: "tok-page-2",
                                                                                    },
                                                                            },
                                                                        },
                                                                    },
                                                                ],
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
                    ],
                },
            },
        };

        const html = `<script>ytcfg.set({"INNERTUBE_API_KEY":"key-123","INNERTUBE_CLIENT_VERSION":"2.2026","VISITOR_DATA":"vis-1"});</script>
<script>var ytInitialData = ${JSON.stringify(ytInitialData)};</script>`;

        const page = parseYoutubePlaylistHtml(html, "PLsys000001");
        expect(page.title).toBe("Systems Course");
        expect(page.channelName).toBe("Prof Channel");
        expect(page.declaredTotal).toBe(12);
        expect(page.continuationToken).toBe("tok-page-2");
        expect(page.innertubeKey).toBe("key-123");
        expect(page.clientVersion).toBe("2.2026");
        expect(page.visitorData).toBe("vis-1");
        expect(page.items).toEqual([
            { videoId: "vid00000001", watchedOnYoutube: true },
            { videoId: "vid00000002", isPlayable: false },
            { videoId: "vid00000003", isLive: true },
        ]);
    });

    test("classifies private and nonexistent playlist alerts into canonical MediaEstimateError codes", () => {
        const privateHtml = `<script>var ytInitialData = ${JSON.stringify({
            alerts: [{ alertRenderer: { text: { simpleText: "This playlist is private." } } }],
        })};</script>`;
        expect(() => parseYoutubePlaylistHtml(privateHtml, "PLpriv01")).toThrow(MediaEstimateError);
        try {
            parseYoutubePlaylistHtml(privateHtml, "PLpriv01");
        } catch (err) {
            expect(err).toBeInstanceOf(MediaEstimateError);
            expect((err as MediaEstimateError).code).toBe("restricted_content");
        }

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

    test("parses continuation response entries and chained token", () => {
        const page = parseYoutubePlaylistContinuation({
            onResponseReceivedActions: [
                {
                    appendContinuationItemsAction: {
                        continuationItems: [
                            { playlistVideoRenderer: { videoId: "vid00000004" } },
                            {
                                continuationItemRenderer: {
                                    continuationEndpoint: {
                                        continuationCommand: { token: "tok-page-3" },
                                    },
                                },
                            },
                        ],
                    },
                },
            ],
        });

        expect(page).toEqual({
            items: [{ videoId: "vid00000004" }],
            continuationToken: "tok-page-3",
        });
    });

    test("parses modern YouTube lockupViewModel playlists, pageHeaderRenderer metadata, and continuationItemViewModel tokens", () => {
        const ytInitialData = {
            metadata: { playlistMetadataRenderer: { title: "Modern Playlist" } },
            header: {
                pageHeaderRenderer: {
                    pageTitle: "Modern Playlist",
                    content: {
                        pageHeaderViewModel: {
                            metadata: {
                                contentMetadataViewModel: {
                                    metadataRows: [
                                        {
                                            metadataParts: [
                                                {
                                                    avatarStack: {
                                                        avatarStackViewModel: {
                                                            text: { content: "by Demo Channel" },
                                                        },
                                                    },
                                                },
                                            ],
                                        },
                                        {
                                            metadataParts: [
                                                { text: { content: "Playlist" } },
                                                { text: { content: "13 videos" } },
                                            ],
                                        },
                                    ],
                                },
                            },
                        },
                    },
                },
            },
            contents: {
                twoColumnBrowseResultsRenderer: {
                    tabs: [
                        {
                            tabRenderer: {
                                content: {
                                    sectionListRenderer: {
                                        contents: [
                                            {
                                                itemSectionRenderer: {
                                                    contents: [
                                                        {
                                                            lockupViewModel: {
                                                                contentId: "_T0ImpXhRSs",
                                                                contentType:
                                                                    "LOCKUP_CONTENT_TYPE_VIDEO",
                                                                contentImage: {
                                                                    thumbnailViewModel: {
                                                                        overlays: [
                                                                            {
                                                                                thumbnailBottomOverlayViewModel:
                                                                                    {
                                                                                        progressBar:
                                                                                            {
                                                                                                thumbnailOverlayProgressBarViewModel:
                                                                                                    {
                                                                                                        startPercent: 95,
                                                                                                    },
                                                                                            },
                                                                                    },
                                                                            },
                                                                        ],
                                                                    },
                                                                },
                                                                rendererContext: {
                                                                    commandContext: {
                                                                        onTap: {
                                                                            innertubeCommand: {
                                                                                watchEndpoint: {
                                                                                    videoId:
                                                                                        "_T0ImpXhRSs",
                                                                                    playlistId:
                                                                                        "PLDnvDSKsy8IE",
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
                                                                contentType:
                                                                    "LOCKUP_CONTENT_TYPE_VIDEO",
                                                                contentImage: {
                                                                    thumbnailViewModel: {
                                                                        overlays: [
                                                                            {
                                                                                thumbnailBottomOverlayViewModel:
                                                                                    {
                                                                                        badges: [
                                                                                            {
                                                                                                thumbnailBadgeViewModel:
                                                                                                    {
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
                                                                    innertubeCommand: {
                                                                        continuationCommand: {
                                                                            token: "tok-modern-2",
                                                                        },
                                                                    },
                                                                },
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
                    ],
                },
            },
        };

        const html = `<script>var ytInitialData = ${JSON.stringify(ytInitialData)};</script>`;
        const page1 = parseYoutubePlaylistHtml(html, "PLDnvDSKsy8IE");

        expect(page1.title).toBe("Modern Playlist");
        expect(page1.channelName).toBe("Demo Channel");
        expect(page1.declaredTotal).toBe(13);
        expect(page1.continuationToken).toBe("tok-modern-2");
        expect(page1.items).toEqual([
            { videoId: "_T0ImpXhRSs", watchedOnYoutube: true },
            { videoId: "XG4MTf0npL0", isLive: true },
        ]);

        const page2 = parseYoutubePlaylistContinuation({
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
        });

        expect(page2).toEqual({
            items: [{ videoId: "edvaF75vOOs" }],
            continuationToken: "tok-modern-3",
        });
    });

    test("partitions remaining items using WatchHistory, YouTube watched overlay, and currentIndex while retaining currentVideoId", () => {
        const items = [
            { videoId: "vid00000001" },
            { videoId: "vid00000002" }, // current video (already has bytes in WatchHistory)
            { videoId: "vid00000003", watchedOnYoutube: true },
            { videoId: "vid00000004" },
        ];
        const watchedKeys = new Set([toVideoKey("youtube", "vid00000002")]);

        const { remainingItems, watchedCount } = partitionRemainingItems(items, watchedKeys, {
            currentVideoId: "vid00000002",
            currentIndex: 2,
        });

        expect(watchedCount).toBe(2);
        expect(remainingItems.map((i) => i.videoId)).toEqual(["vid00000002", "vid00000004"]);
    });

    test("aggregates mixed-resolution videos with ceiling fallback, decimal SI totals, and separate AudioStreamInfo", () => {
        const vod1 = makeVod(
            "V1",
            600,
            [
                { resolution: 1080, sizeBytes: 100_000_000 },
                { resolution: 720, sizeBytes: 50_000_000 },
            ],
            { sizeBytes: 10_000_000, codec: "opus" },
        );
        const vod2 = makeVod(
            "V2",
            400,
            [
                { resolution: 720, sizeBytes: 40_000_000 },
                { resolution: 480, sizeBytes: 20_000_000 },
            ],
            { sizeBytes: 5_000_000, codec: "opus" },
        );

        const bucket = aggregatePlaylistBucket(
            [{ videoId: "vid00000001" }, { videoId: "vid00000002" }],
            new Map([
                ["vid00000001", vod1],
                ["vid00000002", vod2],
            ]),
            { title: "My Course" },
        );

        expect(bucket.itemCount).toBe(2);
        expect(bucket.estimatedCount).toBe(2);
        expect(bucket.fallbackCounts).toEqual({ 1080: 1, 480: 1 });
        expect(bucket.estimate?.durationSeconds).toBe(1000);
        expect(bucket.estimate?.audio).toEqual({
            formatId: 0,
            codec: "opus",
            sizeBytes: 15_000_000,
            bytesPerSecond: 15_000,
            itags: [],
        });
        expect(bucket.estimate?.formats).toEqual([
            {
                kind: "vod",
                resolution: 1080,
                sizeBytes: 140_000_000, // 100M (1080p) + 40M (720p ceiling fallback)
                sizePerSecondBytes: 140_000,
            },
            {
                kind: "vod",
                resolution: 720,
                sizeBytes: 90_000_000, // 50M + 40M
                sizePerSecondBytes: 90_000,
            },
            {
                kind: "vod",
                resolution: 480,
                sizeBytes: 70_000_000, // 50M (lowest available 720p) + 20M (480p)
                sizePerSecondBytes: 70_000,
            },
        ]);
    });
});

describe("createPlaylistEstimator + playlistEstimate client seam", () => {
    let estimator: PlaylistEstimator | undefined;

    beforeEach(async () => {
        await clearMediaCache();
        await clearDatabaseData();
    });

    afterEach(async () => {
        estimator?.dispose();
        estimator = undefined;
        await clearMediaCache();
        await clearDatabaseData();
    });

    test("resolves warm Media Cache playlists immediately in 1 call with zero video network fetches", async () => {
        const vod1 = makeVod("V1", 100, [{ resolution: 1080, sizeBytes: 10_000_000 }], {
            sizeBytes: 1_000_000,
        });
        const vod2 = makeVod("V2", 200, [{ resolution: 1080, sizeBytes: 20_000_000 }], {
            sizeBytes: 2_000_000,
        });
        await saveMediaCache("youtube", "vid00000001", vod1, 600);
        await saveMediaCache("youtube", "vid00000002", vod2, 600);
        await addWatchHistory({ [toVideoKey("youtube", "vid00000001")]: 5_000_000 });

        let videoFetchCalls = 0;
        const source: YoutubePlaylistSourcePort = {
            async fetchFirstPage(): Promise<PlaylistPage> {
                return {
                    title: "Warm Course",
                    declaredTotal: 2,
                    items: [{ videoId: "vid00000001" }, { videoId: "vid00000002" }],
                };
            },
            async fetchContinuationPage() {
                return { items: [] };
            },
            async estimateVideo() {
                videoFetchCalls++;
                throw new Error("should not fetch cached video");
            },
        };

        estimator = createPlaylistEstimator({ source });
        const transport = makeInProcessTransport(estimator);
        const snapshot = await requestPlaylistEstimate(
            "https://www.youtube.com/playlist?list=PLwarm000001",
            { transport },
        );

        expect(videoFetchCalls).toBe(0);
        expect(snapshot.status).toBe("complete");
        expect(snapshot.nextPollMs).toBeUndefined();
        expect(snapshot.counts.watched).toBe(1);
        expect(snapshot.buckets.all.estimate?.formats[0]?.sizeBytes).toBe(30_000_000);
        expect(snapshot.buckets.remaining.itemCount).toBe(1);
        expect(snapshot.buckets.remaining.estimate?.formats[0]?.sizeBytes).toBe(20_000_000);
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
                if (mediaId === "vid00000003") {
                    return liveEstimate;
                }
                return makeVod(mediaId, 100, [{ resolution: 720, sizeBytes: 25_000_000 }]);
            },
        };

        estimator = createPlaylistEstimator({ source, maxItems: 4, pollIntervalMs: 50 });
        const transport = makeInProcessTransport(estimator);
        const snapshots: number[] = [];
        const controller = new AbortController();

        const finalSnapshot = await observePlaylistEstimate(
            "https://www.youtube.com/playlist?list=PLpaged00001",
            (snap) => snapshots.push(snap.counts.estimated),
            { signal: controller.signal, transport },
        );

        expect(snapshots.length).toBeGreaterThanOrEqual(1);
        expect(finalSnapshot?.status).toBe("complete");
        expect(finalSnapshot?.counts.discovered).toBe(4);
        expect(finalSnapshot?.counts.truncated).toBe(true);
        expect(finalSnapshot?.counts.estimated).toBe(2);
        expect(finalSnapshot?.counts.skipped).toBe(2);
        expect(finalSnapshot?.counts.skipReasons).toEqual({
            members_only: 1,
            stream_offline: 1,
        });
        expect(finalSnapshot?.buckets.all.estimate?.formats[0]?.sizeBytes).toBe(50_000_000);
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
        expect(paused?.buckets.all.estimate?.formats[0]?.sizeBytes).toBe(15_000_000);

        shouldRateLimit = false;
        const resumed = await observePlaylistEstimate(url, () => {}, {
            signal: new AbortController().signal,
            intent: "resume",
            transport,
        });
        expect(resumed?.status).toBe("complete");
        expect(resumed?.counts.estimated).toBe(2);
        expect(resumed?.buckets.all.estimate?.formats[0]?.sizeBytes).toBe(30_000_000);
    });

    test("returns complete with empty remaining bucket when all videos are watched", async () => {
        const vod = makeVod("V1", 100, [{ resolution: 720, sizeBytes: 12_000_000 }]);
        await saveMediaCache("youtube", "vid00000001", vod, 600);
        await addWatchHistory({ [toVideoKey("youtube", "vid00000001")]: 12_000_000 });

        const source: YoutubePlaylistSourcePort = {
            async fetchFirstPage() {
                return { title: "Finished Course", items: [{ videoId: "vid00000001" }] };
            },
            async fetchContinuationPage() {
                return { items: [] };
            },
            async estimateVideo() {
                return vod;
            },
        };

        estimator = createPlaylistEstimator({ source });
        const snapshot = await requestPlaylistEstimate(
            "https://www.youtube.com/playlist?list=PLdone000001",
            { transport: makeInProcessTransport(estimator) },
        );

        expect(snapshot.status).toBe("complete");
        expect(snapshot.buckets.all.estimatedCount).toBe(1);
        expect(snapshot.buckets.remaining.itemCount).toBe(0);
        expect(snapshot.buckets.remaining.estimate).toBeUndefined();
    });
});
