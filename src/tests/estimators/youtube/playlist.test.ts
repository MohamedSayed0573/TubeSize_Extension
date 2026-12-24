import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type {
    LiveMediaEstimate,
    PlaylistEstimate,
    VodMediaEstimate,
} from "@app-types/platforms.types";
import { projectPlaylistSummary } from "@shared/domain/mediaEstimate";
import { requestPlaylistEstimate } from "@shared/domain/mediaEstimateClient";
import { MediaEstimateError } from "@shared/domain/mediaEstimateError";
import {
    clearMediaCache,
    saveMediaCache,
    savePlaylistManifestCache,
} from "@shared/extension/mediaCache";
import { Effect } from "effect";

import { createEstimatePlaylist } from "@/entrypoints/background/estimatePlaylist";
import { attemptPromise } from "@/entrypoints/background/media";
import { createYoutubePlaylistEstimator } from "@/entrypoints/background/platforms/youtube/estimatePlaylist";
import {
    aggregatePlaylistFormats,
    parseYoutubePlaylistHtml,
} from "@/entrypoints/background/platforms/youtube/playlist";
import { onBackgroundMessage } from "@/messaging";

import { effectTest } from "../../effectTest";
import { stubFetch } from "../../fetchStub";
import { waitFor } from "../../waitFor";

const vod = (dur: number, tiers: Array<[number, number]>, audio?: number): VodMediaEstimate => ({
    platform: "youtube",
    contentType: "vod",
    title: "V",
    durationSeconds: dur,
    formats: tiers.map(([resolution, sizeBytes]) => ({
        kind: "vod" as const,
        resolution,
        sizeBytes,
        sizePerSecondBytes: sizeBytes / dur,
    })),
    ...(audio && {
        audio: {
            formatId: 251,
            codec: "opus" as const,
            sizeBytes: audio,
            bytesPerSecond: audio / dur,
            itags: [],
        },
    }),
});

const makePlaylistEstimate = (playlistId: string, durationSeconds: number): PlaylistEstimate => ({
    playlistId,
    durationSeconds,
    hasAudio: false,
    counts: { discovered: 1, estimated: 1, skipped: 0, truncated: false },
    formats: [],
});

const wrapBrowse = (contentsJson: string, extraJson = "") =>
    `<script>var ytInitialData = {${extraJson ? `${extraJson},` : ""}"contents":{"twoColumnBrowseResultsRenderer":{"tabs":[{"tabRenderer":{"content":{"sectionListRenderer":{"contents":[{"itemSectionRenderer":{"contents":${contentsJson}}}]}}}}]}}};</script>`;

const fetchCappedFirstPage = async () => ({
    title: "Large Playlist",
    hasMore: true,
    items: [
        { videoId: "vid00000001" },
        { videoId: "vid00000002" },
        { videoId: "vid00000003" },
        { videoId: "vid00000004" },
        { videoId: "vid00000005" },
    ],
});

describe("youtubePlaylist parsing & aggregation", () => {
    test("parses legacy renderers, alerts, lockupViewModel, and hasMore markers", () => {
        const legacyHtml = wrapBrowse(
            `[{"playlistVideoListRenderer":{"playlistId":"PLsys000001","contents":[{"playlistVideoRenderer":{"videoId":"vid00000001","isPlayable":true}},{"playlistVideoRenderer":{"videoId":"vid00000002","isPlayable":false}},{"playlistVideoRenderer":{"videoId":"vid00000003","thumbnailOverlays":[{"thumbnailOverlayTimeStatusRenderer":{"style":"LIVE"}}]}},{"continuationItemRenderer":{"continuationEndpoint":{"continuationCommand":{"token":"tok-2"}}}}]}}]`,
            `"metadata":{"playlistMetadataRenderer":{"title":"Systems Course"}}`,
        );
        expect(parseYoutubePlaylistHtml(legacyHtml, "PLsys000001")).toEqual({
            title: "Systems Course",
            hasMore: true,
            items: [
                { videoId: "vid00000001" },
                { videoId: "vid00000002", isPlayable: false },
                { videoId: "vid00000003", isLive: true },
            ],
        });

        for (const msg of ["This playlist is private.", "The playlist does not exist."]) {
            const html = `<script>var ytInitialData = {"alerts":[{"alertRenderer":{"text":{"simpleText":${JSON.stringify(msg)}}}}]};</script>`;
            expect(() => parseYoutubePlaylistHtml(html, "PL1")).toThrow(MediaEstimateError);
        }

        const modernHtml = wrapBrowse(
            `[{"lockupViewModel":{"contentId":"_T0ImpXhRSs","contentType":"LOCKUP_CONTENT_TYPE_VIDEO","rendererContext":{"commandContext":{"onTap":{"innertubeCommand":{"watchEndpoint":{"videoId":"_T0ImpXhRSs","playlistId":"PLDnvDSKsy8IE"}}}}}}},{"lockupViewModel":{"contentId":"XG4MTf0npL0","contentType":"LOCKUP_CONTENT_TYPE_VIDEO","contentImage":{"thumbnailViewModel":{"overlays":[{"thumbnailBottomOverlayViewModel":{"badges":[{"thumbnailBadgeViewModel":{"badgeStyle":"THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE"}}]}}]}}}},{"continuationItemViewModel":{"continuationCommand":{"innertubeCommand":{"continuationCommand":{"token":"tok-m2"}}}}}]`,
            `"header":{"pageHeaderRenderer":{"pageTitle":"Modern Playlist"}}`,
        );
        expect(parseYoutubePlaylistHtml(modernHtml, "PLDnvDSKsy8IE")).toEqual({
            title: "Modern Playlist",
            hasMore: true,
            items: [{ videoId: "_T0ImpXhRSs" }, { videoId: "XG4MTf0npL0", isLive: true }],
        });
    });

    test("aggregates mixed resolutions strictly without ceiling fallback and scopes per-tier audio", () => {
        const agg = aggregatePlaylistFormats(
            [{ videoId: "v1" }, { videoId: "v2" }],
            new Map([
                [
                    "v1",
                    vod(
                        600,
                        [
                            [1080, 100e6],
                            [720, 50e6],
                        ],
                        10e6,
                    ),
                ],
                [
                    "v2",
                    vod(
                        400,
                        [
                            [720, 40e6],
                            [480, 20e6],
                        ],
                        5e6,
                    ),
                ],
            ]),
        );
        expect(agg).toMatchObject({ estimatedCount: 2, durationSeconds: 1000, hasAudio: true });
        expect(
            agg.formats.map((f) => [
                f.resolution,
                f.videoCount,
                f.videoSizeBytes,
                f.audioSizeBytes,
            ]),
        ).toEqual([
            [1080, 1, 100e6, 10e6],
            [720, 2, 90e6, 15e6],
            [480, 1, 20e6, 5e6],
        ]);
        const playlistEstimate = {
            playlistId: "PLtest000001",
            durationSeconds: agg.durationSeconds,
            hasAudio: agg.hasAudio,
            counts: {
                discovered: 3,
                estimated: agg.estimatedCount,
                skipped: 1,
                truncated: true,
            },
            formats: agg.formats,
        };
        const withAudio = projectPlaylistSummary(playlistEstimate, { includeAudio: true });
        expect(withAudio.formats.map((f) => f.sizeBytes)).toEqual([110e6, 105e6, 25e6]);
        expect(withAudio.formats[0]?.sizePerSecondBytes).toBeCloseTo(110e6 / 600);
        expect(withAudio.formats.map((f) => f.resolutionLabel)).toEqual(["1080p", "720p", "480p"]);
        expect(withAudio.formats.map((f) => Boolean(f.partialLabel))).toEqual([true, false, true]);
        expect(withAudio.noteText).toContain(" · ");
        expect(
            projectPlaylistSummary(playlistEstimate, { includeAudio: false }).formats.map(
                (f) => f.sizeBytes,
            ),
        ).toEqual([100e6, 90e6, 20e6]);

        const shortPlaylist = projectPlaylistSummary({
            ...playlistEstimate,
            durationSeconds: 45,
            formats: [
                {
                    resolution: 1080,
                    videoCount: 1,
                    durationSeconds: 45,
                    videoSizeBytes: 5e6,
                    audioSizeBytes: 1e6,
                },
                {
                    resolution: 720,
                    videoCount: 1,
                    durationSeconds: 60,
                    videoSizeBytes: 4e6,
                    audioSizeBytes: 1e6,
                },
            ],
        });
        expect(shortPlaylist.formats.map((f) => f.hideRate)).toEqual([true, undefined]);
    });
});

describe("createYoutubePlaylistEstimator + client seam", () => {
    beforeEach(clearMediaCache);
    afterEach(clearMediaCache);

    test("peek returns null cold, hydrates warm cache with zero fetches, and rejects /watch URLs", async () => {
        let fetches = 0;
        const est = createYoutubePlaylistEstimator({
            fetchFirstPage: () =>
                Effect.sync(() => ({ title: "Warm", items: [{ videoId: `v${++fetches}` }] })),
            estimateVideo: () =>
                Effect.sync(() => {
                    fetches++;
                    throw new Error("should not fetch");
                }),
        });
        const playlist = {
            kind: "playlist" as const,
            platform: "youtube" as const,
            playlistId: "PLwarm000001",
        };
        const url = "https://www.youtube.com/playlist?list=PLwarm000001";
        const detach = onBackgroundMessage("estimatePlaylist", async ({ data }) => ({
            success: true,
            data: await Effect.runPromise(
                est(playlist, { intent: data.intent, av1Supported: data.av1Supported }),
            ),
        }));
        try {
            expect(await requestPlaylistEstimate(url, { intent: "peek" })).toBeNull();
        } finally {
            detach();
        }

        await savePlaylistManifestCache("PLwarm000001", {
            playlistId: "PLwarm000001",
            title: "Warm Course",
            truncated: false,
            items: [{ videoId: "vid00000001" }, { videoId: "vid00000002" }],
        });
        await saveMediaCache("youtube", "vid00000001", vod(100, [[1080, 10e6]], 1e6), 600);
        await saveMediaCache("youtube", "vid00000002", vod(200, [[1080, 20e6]], 2e6), 600);

        const warm = await Effect.runPromise(est(playlist, { intent: "peek" }));
        expect(warm?.title).toBe("Warm Course");
        expect(warm?.formats[0]).toMatchObject({ videoSizeBytes: 30e6, audioSizeBytes: 3e6 });
        expect(fetches).toBe(0);
        await expect(
            requestPlaylistEstimate(
                "https://www.youtube.com/watch?v=I82j7AzMU80&list=PLwarm000001",
            ),
        ).rejects.toThrow(MediaEstimateError);
        await expect(
            createEstimatePlaylist().estimatePlaylist({
                url: "https://www.youtube.com/watch?v=I82j7AzMU80&list=PLwarm000001",
                intent: "start",
            }),
        ).rejects.toMatchObject({ code: "unsupported_url" });
    });

    test("createEstimatePlaylist deduplicates in-flight runs across start/peek, isolates distinct keys, and clears on failure", async () => {
        type Deferred = {
            resolve: (value: PlaylistEstimate) => void;
            reject: (err: Error) => void;
        };
        const deferredByCall: Array<{ key: string; deferred: Deferred }> = [];
        const { estimatePlaylist: estimate } = createEstimatePlaylist((playlist, context) =>
            attemptPromise(
                () =>
                    new Promise<PlaylistEstimate>((resolve, reject) => {
                        deferredByCall.push({
                            key: `${playlist.playlistId}:${context.av1Supported ? "av1" : "default"}`,
                            deferred: { resolve, reject },
                        });
                    }),
            ),
        );
        const urlA = "https://www.youtube.com/playlist?list=PLdedup0001";
        const urlB = "https://www.youtube.com/playlist?list=PLdedup0002";

        const firstA = estimate({ url: urlA, intent: "start", av1Supported: false });
        const joinedStartA = estimate({ url: urlA, intent: "start", av1Supported: false });
        const joinedPeekA = estimate({ url: urlA, intent: "peek", av1Supported: false });
        const av1A = estimate({ url: urlA, intent: "start", av1Supported: true });
        const firstB = estimate({ url: urlB, intent: "start", av1Supported: false });

        expect(deferredByCall.map((entry) => entry.key)).toEqual([
            "PLdedup0001:default",
            "PLdedup0001:av1",
            "PLdedup0002:default",
        ]);

        const estADefault = makePlaylistEstimate("PLdedup0001", 100);
        const estAAv1 = makePlaylistEstimate("PLdedup0001", 120);
        const estBDefault = makePlaylistEstimate("PLdedup0002", 200);
        deferredByCall[0]?.deferred.resolve(estADefault);
        deferredByCall[1]?.deferred.resolve(estAAv1);
        deferredByCall[2]?.deferred.resolve(estBDefault);

        expect(await Promise.all([firstA, joinedStartA, joinedPeekA, av1A, firstB])).toEqual([
            estADefault,
            estADefault,
            estADefault,
            estAAv1,
            estBDefault,
        ]);

        const failing = estimate({ url: urlA, intent: "start" });
        deferredByCall[3]?.deferred.reject(new MediaEstimateError("rate_limited", "429"));
        await expect(failing).rejects.toMatchObject({ code: "rate_limited" });

        const retried = estimate({ url: urlA, intent: "start" });
        expect(deferredByCall).toHaveLength(5);
        deferredByCall[4]?.deferred.resolve(estADefault);
        expect(await retried).toEqual(estADefault);
    });

    test("reports a run's progress, starting from cached and skipped videos", async () => {
        const playlistId = "PLprog000001";
        await savePlaylistManifestCache(playlistId, {
            playlistId,
            truncated: false,
            items: [
                { videoId: "vid00000001" },
                { videoId: "vid00000002", isPlayable: false },
                { videoId: "vid00000003" },
                { videoId: "vid00000004" },
            ],
        });
        await saveMediaCache("youtube", "vid00000001", vod(100, [[720, 10e6]]), 600);
        const firstFetch = Promise.withResolvers<VodMediaEstimate>();
        const secondFetch = Promise.withResolvers<VodMediaEstimate>();
        const { estimatePlaylist, getPlaylistProgress } = createEstimatePlaylist(
            createYoutubePlaylistEstimator({
                concurrency: 1,
                estimateVideo: (id) =>
                    attemptPromise(() =>
                        id === "vid00000003" ? firstFetch.promise : secondFetch.promise,
                    ),
            }),
        );
        const url = `https://www.youtube.com/playlist?list=${playlistId}`;
        expect(getPlaylistProgress(url)).toBeNull();

        const run = estimatePlaylist({ url, intent: "start" });
        expect(getPlaylistProgress(url)).toBeNull();
        await waitFor(() => expect(getPlaylistProgress(url)).toEqual({ completed: 2, total: 4 }));
        expect(getPlaylistProgress("https://www.youtube.com/playlist?list=PLother0001")).toBeNull();

        firstFetch.reject(new MediaEstimateError("members_only", "Members"));
        await waitFor(() => expect(getPlaylistProgress(url)).toEqual({ completed: 3, total: 4 }));
        secondFetch.resolve(vod(100, [[720, 20e6]]));
        await run;
        expect(getPlaylistProgress(url)).toBeNull();
    });

    test(
        "caps at maxItems with truncated=true, skips unavailable/live, and throws rate_limited on 429",
        effectTest(function* () {
            const live: LiveMediaEstimate = {
                platform: "youtube",
                contentType: "live",
                formats: [{ kind: "live", resolution: 1080, sizePerSecondBytes: 500_000 }],
            };
            const capped = yield* createYoutubePlaylistEstimator({
                maxItems: 4,
                fetchFirstPage: () => attemptPromise(fetchCappedFirstPage),
                estimateVideo: (id) => {
                    if (id === "vid00000002") {
                        return Effect.fail(new MediaEstimateError("members_only", "Members"));
                    }
                    return Effect.succeed(id === "vid00000003" ? live : vod(100, [[720, 25e6]]));
                },
            })(
                { kind: "playlist", platform: "youtube", playlistId: "PLcapped001" },
                { intent: "start" },
            );
            expect(capped?.counts).toEqual({
                discovered: 4,
                estimated: 2,
                skipped: 2,
                truncated: true,
            });
            expect(capped?.formats[0]?.videoSizeBytes).toBe(50e6);

            let rateLimited = true;
            const rlEst = createYoutubePlaylistEstimator({
                concurrency: 1,
                fetchFirstPage: () =>
                    Effect.succeed({
                        title: "RL",
                        items: [{ videoId: "v1" }, { videoId: "v2" }],
                    }),
                estimateVideo: (id) =>
                    id === "v2" && rateLimited
                        ? Effect.fail(new MediaEstimateError("rate_limited", "429"))
                        : Effect.succeed(vod(100, [[720, 15e6]])),
            });
            const rlPlaylist = {
                kind: "playlist" as const,
                platform: "youtube" as const,
                playlistId: "PLrate000001",
            };
            expect(yield* Effect.flip(rlEst(rlPlaylist, { intent: "start" }))).toMatchObject({
                code: "rate_limited",
            });
            rateLimited = false;
            expect(
                (yield* rlEst(rlPlaylist, { intent: "start" }))?.formats[0]?.videoSizeBytes,
            ).toBe(30e6);
        }),
    );

    test("a rate limit aborts the videos still being fetched and starts no more", async () => {
        const ids = ["vid00000001", "vid00000002", "vid00000003", "vid00000004"];
        await savePlaylistManifestCache("PLabort00001", {
            playlistId: "PLabort00001",
            truncated: false,
            items: ids.map((videoId) => ({ videoId })),
        });
        const requested: string[] = [];
        const aborted: string[] = [];
        stubFetch((input, init) => {
            const videoId = new URL(input.toString()).searchParams.get("v") ?? "";
            requested.push(videoId);
            if (videoId === "vid00000003") return new Response("slow down", { status: 429 });
            return new Promise((_resolve, reject) => {
                init?.signal?.addEventListener("abort", () => {
                    aborted.push(videoId);
                    reject(init.signal?.reason);
                });
            });
        });

        await expect(
            createEstimatePlaylist().estimatePlaylist({
                url: "https://www.youtube.com/playlist?list=PLabort00001",
                intent: "start",
            }),
        ).rejects.toMatchObject({ code: "rate_limited", status: 429 });
        expect(requested).toEqual(["vid00000001", "vid00000002", "vid00000003"]);
        expect(aborted).toEqual(["vid00000001", "vid00000002"]);
    });
});
