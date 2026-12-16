import { describe, expect, test } from "bun:test";

import { selectPageVideos } from "@/entrypoints/background/pageVideos/selectPageVideos";

import { makeFrame, makeObserved, makeProgressiveTrack, makeVideo } from "./helpers";

describe("selectPageVideos", () => {
    test("orders playing videos first, then main-frame, subframe, and document order", () => {
        const firstVideo = makeVideo({
            currentSrc: "https://cdn.example.com/first.mp4",
            durationSeconds: 30,
            title: "First Clip",
            order: 0,
        });
        const embedIframe = {
            url: "https://www.youtube-nocookie.com/embed/yaodD79Q4iE",
            title: "Embedded Talk",
            order: 1,
        };
        const playingVideo = makeVideo({
            currentSrc: "https://cdn.example.com/playing.mp4",
            durationSeconds: 95,
            videoHeight: 1080,
            isPlaying: true,
            title: "Playing Clip",
            order: 2,
        });
        const embedVideo = makeVideo({
            currentSrc: "blob:https://www.youtube-nocookie.com/internal",
            videoHeight: 720,
        });

        const mainFrame = makeFrame({
            frameUrl: "https://blog.example.com/post",
            pageTitle: "Embedded Post",
            iframes: [embedIframe],
            videos: [firstVideo, playingVideo],
        });
        const embedFrame = makeFrame({
            frameId: 7,
            frameUrl: embedIframe.url,
            videos: [embedVideo],
        });

        expect(
            selectPageVideos([mainFrame, embedFrame], []).videos.map((video) => video.id),
        ).toEqual([
            "direct:https://cdn.example.com/playing.mp4",
            "direct:https://cdn.example.com/first.mp4",
            "embed:https://youtube.com/watch?v=yaodD79Q4iE",
        ]);

        // Playing subframe video comes before idle main-frame video; idle main-frame comes before idle subframe.
        const mainFrameClip = makeFrame({
            frameUrl: "https://blog.example.com/post",
            videos: [{ ...firstVideo, isPlaying: false, order: 9 }],
        });
        const subframePlayer = makeFrame({
            frameId: 7,
            frameUrl: "https://player.example.com/embed",
            videos: [
                makeVideo({
                    currentSrc: "https://cdn.example.com/subframe.mp4",
                    isPlaying: true,
                }),
                makeVideo({
                    currentSrc: "https://cdn.example.com/subframe-idle.mp4",
                    isPlaying: false,
                }),
            ],
        });

        expect(
            selectPageVideos([mainFrameClip, subframePlayer], []).videos.map((video) => video.id),
        ).toEqual([
            "direct:https://cdn.example.com/subframe.mp4",
            "direct:https://cdn.example.com/first.mp4",
            "direct:https://cdn.example.com/subframe-idle.mp4",
        ]);
    });

    test("selects a sole idle video (direct, embed, or MSE with HLS variant grouping)", () => {
        expect(
            selectPageVideos(
                [
                    makeFrame({
                        pageTitle: "Standalone Clip",
                        videos: [
                            makeVideo({
                                currentSrc: "https://cdn.example.com/clip.mp4",
                                durationSeconds: 45,
                                videoHeight: 720,
                            }),
                        ],
                    }),
                ],
                [],
            ).videos,
        ).toEqual([
            {
                id: "direct:https://cdn.example.com/clip.mp4",
                title: "Standalone Clip",
                isPlaying: false,
                currentResolution: 720,
                source: {
                    kind: "direct",
                    url: "https://cdn.example.com/clip.mp4",
                    durationSeconds: 45,
                    videoHeight: 720,
                },
            },
        ]);

        expect(
            selectPageVideos(
                [
                    makeFrame({
                        iframes: [
                            {
                                url: "https://www.youtube.com/embed/yaodD79Q4iE",
                                title: "Idle Talk",
                            },
                        ],
                    }),
                    makeFrame({
                        frameId: 3,
                        frameUrl: "https://www.youtube.com/embed/yaodD79Q4iE",
                        videos: [
                            makeVideo({
                                currentSrc: "blob:https://www.youtube.com/internal",
                                videoHeight: 1080,
                            }),
                        ],
                    }),
                ],
                [],
            ).videos,
        ).toEqual([
            {
                id: "embed:https://youtube.com/watch?v=yaodD79Q4iE",
                title: "Idle Talk",
                isPlaying: false,
                currentResolution: 1080,
                source: {
                    kind: "platform-embed",
                    url: "https://youtube.com/watch?v=yaodD79Q4iE",
                },
            },
        ]);

        const mseFrames = [
            makeFrame({
                videos: [
                    makeVideo({
                        currentSrc: "blob:https://player.example.com/1234",
                        durationSeconds: 240,
                        videoHeight: 1080,
                        title: "Main Stream",
                    }),
                ],
            }),
        ];
        const hlsObserved = [
            makeObserved("https://cdn.example.com/main/master.m3u8", { observedAt: 1 }),
            makeObserved("https://cdn.example.com/main/1080p.m3u8", { observedAt: 2 }),
        ];

        expect(selectPageVideos(mseFrames, hlsObserved).videos).toEqual([
            {
                id: "hls:https://cdn.example.com/main/master.m3u8",
                source: {
                    kind: "hls",
                    url: "https://cdn.example.com/main/master.m3u8",
                    durationSeconds: 240,
                },
                title: "Main Stream",
                isPlaying: false,
                currentResolution: 1080,
            },
        ]);
    });

    test("pairs playing MSE player with latest manifest, handles in-page switches, and groups nested HLS variants", () => {
        // When multiple blob players share one observed manifest, pair it with the playing player.
        const singleManifestFrames = [
            makeFrame({
                videos: [
                    makeVideo({
                        currentSrc: "blob:https://example.com/idle",
                        durationSeconds: 60,
                        title: "Idle Placeholder",
                    }),
                    makeVideo({
                        currentSrc: "blob:https://example.com/active",
                        durationSeconds: 180,
                        isPlaying: true,
                        title: "Active Stream",
                    }),
                ],
            }),
        ];
        expect(
            selectPageVideos(singleManifestFrames, [
                makeObserved("https://cdn.example.com/b/manifest.mpd", { observedAt: 2 }),
            ]).videos,
        ).toMatchObject([
            {
                id: "dash:https://cdn.example.com/b/manifest.mpd",
                title: "Active Stream",
                isPlaying: true,
                source: { kind: "dash", durationSeconds: 180 },
            },
        ]);

        // In-page video switch (1 blob player, older lesson-1 group + newer lesson-2 group):
        const switchedFrames = [
            makeFrame({
                videos: [
                    makeVideo({
                        currentSrc: "blob:https://example.com/current-lesson",
                        durationSeconds: 600,
                        isPlaying: true,
                        title: "Lesson 2",
                    }),
                ],
            }),
        ];
        const switchedObserved = [
            makeObserved("https://cdn.example.com/lesson-1/master.m3u8", { observedAt: 10 }),
            makeObserved("https://cdn.example.com/lesson-1/1080p.m3u8", { observedAt: 11 }),
            makeObserved("https://cdn.example.com/lesson-2/master.m3u8", { observedAt: 50 }),
            makeObserved("https://cdn.example.com/lesson-2/720p.m3u8", { observedAt: 51 }),
        ];
        expect(selectPageVideos(switchedFrames, switchedObserved).videos).toMatchObject([
            {
                id: "hls:https://cdn.example.com/lesson-2/master.m3u8",
                title: "Lesson 2",
            },
        ]);

        // Nested variant paths (e.g. Mux/hls.js) group under their parent master playlist.
        const muxFrames = [
            makeFrame({
                videos: [
                    makeVideo({
                        currentSrc: "blob:https://hlsjs.video-dev.org/stream",
                        durationSeconds: 634,
                        isPlaying: true,
                    }),
                ],
            }),
        ];
        const muxObserved = [
            makeObserved("https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8", { observedAt: 10 }),
            makeObserved("https://test-streams.mux.dev/x36xhzz/url_0/variant_hd.m3u8", {
                observedAt: 11,
            }),
        ];
        expect(selectPageVideos(muxFrames, muxObserved).videos).toMatchObject([
            { id: "hls:https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8" },
        ]);
    });

    test("emits a platform embed from its scanned child frame when the parent iframe URL redirected", () => {
        const result = selectPageVideos(
            [
                {
                    frameId: 0,
                    frameUrl: "https://news.example.com/story",
                    iframes: [{ url: "https://news.example.com/embed-redirect?id=1" }],
                    videos: [],
                },
                {
                    frameId: 7,
                    frameUrl: "https://www.youtube.com/embed/yaodD79Q4iE",
                    pageTitle: "Redirected Demo",
                    iframes: [],
                    videos: [
                        {
                            currentSrc: "blob:https://www.youtube.com/abc",
                            sources: [],
                            videoHeight: 1080,
                            isPlaying: true,
                        },
                    ],
                },
            ],
            [],
        );

        expect(result.videos).toEqual([
            {
                id: "embed:https://youtube.com/watch?v=yaodD79Q4iE",
                source: {
                    kind: "platform-embed",
                    url: "https://youtube.com/watch?v=yaodD79Q4iE",
                },
                title: "Redirected Demo",
                isPlaying: true,
                currentResolution: 1080,
            },
        ]);
    });

    test("prefers active blob MSE playback over inactive fallback <source> children", () => {
        const result = selectPageVideos(
            [
                {
                    frameId: 0,
                    frameUrl: "https://stream.example.com/watch",
                    iframes: [],
                    videos: [
                        {
                            currentSrc: "blob:https://stream.example.com/live-mse",
                            sources: [
                                {
                                    url: "https://stream.example.com/fallback.mp4",
                                    type: "video/mp4",
                                },
                            ],
                            durationSeconds: 300,
                            videoHeight: 1080,
                            isPlaying: true,
                            title: "Live MSE",
                        },
                    ],
                },
            ],
            [
                {
                    kind: "hls",
                    url: "https://cdn.example.com/live/master.m3u8",
                    frameId: 0,
                    observedAt: 100,
                },
            ],
        );

        expect(result.videos).toEqual([
            {
                id: "hls:https://cdn.example.com/live/master.m3u8",
                source: {
                    kind: "hls",
                    url: "https://cdn.example.com/live/master.m3u8",
                    durationSeconds: 300,
                },
                title: "Live MSE",
                isPlaying: true,
                currentResolution: 1080,
            },
        ]);
    });

    test("resolves nominal tier for cropped embedded YouTube videos from videoWidth and videoHeight", () => {
        const mainFrame = makeFrame({
            frameUrl: "https://blog.example.com/post",
            iframes: [
                {
                    url: "https://www.youtube.com/embed/yaodD79Q4iE",
                    title: "Ultrawide Trailer",
                },
            ],
        });
        const embedFrame = makeFrame({
            frameId: 5,
            frameUrl: "https://www.youtube.com/embed/yaodD79Q4iE",
            videos: [
                makeVideo({
                    currentSrc: "blob:https://www.youtube.com/internal",
                    videoWidth: 1920,
                    videoHeight: 804,
                    isPlaying: true,
                }),
            ],
        });

        const [video] = selectPageVideos([mainFrame, embedFrame], []).videos;
        expect(video?.currentResolution).toBe(1080);
    });

    test("filters off-screen videos and embeds, keeps playing off-screen videos, and falls back to partially touching videos", () => {
        const frame = makeFrame({
            iframes: [
                {
                    url: "https://www.youtube.com/embed/offscreen01",
                    title: "Off-screen Embed",
                    order: 0,
                    viewportRatio: 0,
                },
                {
                    url: "https://www.youtube.com/embed/visible0001",
                    title: "Visible Embed",
                    order: 1,
                    viewportRatio: 0.4,
                },
            ],
            videos: [
                makeVideo({
                    currentSrc: "https://cdn.example.com/offscreen-preload.mp4",
                    isPlaying: false,
                    viewportRatio: 0,
                    order: 2,
                }),
                makeVideo({
                    currentSrc: "https://cdn.example.com/offscreen-playing.mp4",
                    isPlaying: true,
                    viewportRatio: 0,
                    order: 3,
                }),
                makeVideo({
                    currentSrc: "https://cdn.example.com/barely-touching.mp4",
                    isPlaying: false,
                    viewportRatio: 0.1,
                    order: 4,
                }),
            ],
        });

        // Playing off-screen video + >=25% visible embed qualify; 0% and 10% idle candidates are filtered out.
        expect(selectPageVideos([frame], [])).toMatchObject({
            hasOffscreenVideo: false,
            videos: [
                { id: "direct:https://cdn.example.com/offscreen-playing.mp4", isPlaying: true },
                { id: "embed:https://youtube.com/watch?v=visible0001", isPlaying: false },
            ],
        });

        // When nothing is playing or >=25% visible, fall back to >0% touching viewport.
        const touchingOnly = makeFrame({
            videos: [
                makeVideo({
                    currentSrc: "https://cdn.example.com/offscreen.mp4",
                    viewportRatio: 0,
                }),
                makeVideo({
                    currentSrc: "https://cdn.example.com/peeking.mp4",
                    viewportRatio: 0.1,
                }),
            ],
        });
        expect(selectPageVideos([touchingOnly], [])).toMatchObject({
            hasOffscreenVideo: false,
            videos: [{ id: "direct:https://cdn.example.com/peeking.mp4" }],
        });

        // When mounted videos exist only off-screen, report hasOffscreenVideo: true.
        const allOffscreen = makeFrame({
            videos: [
                makeVideo({
                    currentSrc: "https://cdn.example.com/offscreen.mp4",
                    viewportRatio: 0,
                }),
            ],
        });
        expect(selectPageVideos([allOffscreen], [])).toEqual({
            videos: [],
            hasOffscreenVideo: true,
        });
    });

    test("scales subframe video visibility by each ancestor iframe's visible area", () => {
        const mainFrame = makeFrame({
            frameUrl: "https://blog.example.com/post",
            iframes: [
                {
                    url: "https://player.example.com/embed/offscreen",
                    order: 0,
                    viewportRatio: 0,
                },
                {
                    url: "https://player.example.com/embed/visible",
                    order: 1,
                    viewportRatio: 0.5,
                },
            ],
        });
        const offscreenFrame = makeFrame({
            frameId: 7,
            frameUrl: "https://player.example.com/embed/offscreen",
            videos: [
                makeVideo({
                    currentSrc: "https://cdn.example.com/inside-offscreen.mp4",
                    viewportRatio: 1,
                }),
            ],
        });
        const visibleFrame = makeFrame({
            frameId: 8,
            frameUrl: "https://player.example.com/embed/visible",
            videos: [
                makeVideo({
                    currentSrc: "https://cdn.example.com/inside-visible.mp4",
                    viewportRatio: 0.8,
                }),
            ],
        });

        // 0.5 (parent iframe) × 0.8 (video inside the frame) = 40% visible.
        expect(selectPageVideos([mainFrame, offscreenFrame, visibleFrame], [])).toEqual({
            hasOffscreenVideo: false,
            videos: [
                {
                    id: "direct:https://cdn.example.com/inside-visible.mp4",
                    isPlaying: false,
                    source: {
                        kind: "direct",
                        url: "https://cdn.example.com/inside-visible.mp4",
                    },
                },
            ],
        });

        // Without the visible sibling, the off-screen iframe's video is only off-screen.
        expect(selectPageVideos([mainFrame, offscreenFrame], [])).toEqual({
            videos: [],
            hasOffscreenVideo: true,
        });
    });

    test("pairs progressive tracks by activity, combines audio into total size, respects manifest precedence, and ignores bare site titles", () => {
        const mseFrame = makeFrame({
            frameUrl: "https://www.facebook.com/watch",
            pageTitle: "Facebook",
            videos: [
                makeVideo({
                    sources: [],
                    hasLoadedMedia: true,
                    durationSeconds: 120,
                    videoHeight: 720,
                    isPlaying: true,
                    viewportRatio: 1,
                }),
            ],
        });
        const observed = [
            makeProgressiveTrack("https://cdn.example.com/v-older.mp4", {
                observedAt: 10,
                observedBytes: 100_000,
                totalBytes: 5_000_000,
            }),
            makeProgressiveTrack("https://cdn.example.com/v-active-big.mp4", {
                observedAt: 20,
                observedBytes: 800_000,
                totalBytes: 8_000_000,
            }),
            makeProgressiveTrack("https://cdn.example.com/a-track.m4a", {
                mimeHint: "audio",
                observedAt: 21,
                observedBytes: 64_000,
                totalBytes: 1_200_000,
            }),
        ];

        // Bare "Facebook" pageTitle is omitted so the popup uses the "<Site> Video" fallback,
        // and audio bytes (1.2 MB) are combined into one total size (9.2 MB).
        expect(selectPageVideos([mseFrame], observed)).toEqual({
            hasOffscreenVideo: false,
            videos: [
                {
                    id: "direct:https://cdn.example.com/v-active-big.mp4",
                    isPlaying: true,
                    currentResolution: 720,
                    source: {
                        kind: "direct",
                        url: "https://cdn.example.com/v-active-big.mp4",
                        durationSeconds: 120,
                        videoHeight: 720,
                        sizeBytes: 9_200_000,
                    },
                },
            ],
        });

        // A source-less <video> without hasLoadedMedia does not claim progressive tracks.
        const unloadedFrame = makeFrame({
            videos: [makeVideo({ sources: [], hasLoadedMedia: false, viewportRatio: 1 })],
        });
        expect(selectPageVideos([unloadedFrame], observed)).toEqual({
            videos: [],
            hasOffscreenVideo: false,
        });

        // If an HLS/DASH manifest exists in the same frame, progressive tracks are ignored.
        const withManifest = [
            ...observed,
            makeObserved("https://cdn.example.com/master.m3u8", { observedAt: 5 }),
        ];
        expect(selectPageVideos([mseFrame], withManifest).videos).toMatchObject([
            { source: { kind: "hls", url: "https://cdn.example.com/master.m3u8" } },
        ]);
    });

    test("matches MP4 tracks by duration, role, and resolution even when audio uses video/mp4 alongside preloaded reels", () => {
        const reelFrame = makeFrame({
            frameUrl: "https://www.facebook.com/profile.php?id=123",
            pageTitle: "Facebook",
            videos: [
                makeVideo({
                    sources: [],
                    hasLoadedMedia: true,
                    durationSeconds: 446.19,
                    videoWidth: 720,
                    videoHeight: 1280,
                    isPlaying: true,
                    viewportRatio: 1,
                }),
            ],
        });

        const observed = [
            makeProgressiveTrack("https://cdn.example.com/reel-main-video.mp4", {
                observedAt: 100,
                observedBytes: 1_150_000,
                totalBytes: 10_985_521,
                mimeHint: "video",
                probe: {
                    probed: true,
                    role: "video",
                    durationSeconds: 446.07,
                    width: 720,
                    height: 1280,
                },
            }),
            makeProgressiveTrack("https://cdn.example.com/reel-main-audio.mp4", {
                observedAt: 200,
                observedBytes: 255_000,
                totalBytes: 2_947_772,
                mimeHint: "video",
                probe: {
                    probed: true,
                    role: "audio",
                    durationSeconds: 446.19,
                },
            }),
            makeProgressiveTrack("https://cdn.example.com/neighbor-video.mp4", {
                observedAt: 250,
                observedBytes: 80_000,
                totalBytes: 946_584,
                mimeHint: "video",
                probe: {
                    probed: true,
                    role: "video",
                    durationSeconds: 90,
                    width: 360,
                    height: 640,
                },
            }),
            makeProgressiveTrack("https://cdn.example.com/neighbor-audio.mp4", {
                observedAt: 260,
                observedBytes: 16_000,
                totalBytes: 570_297,
                mimeHint: "video",
                probe: {
                    probed: true,
                    role: "audio",
                    durationSeconds: 90.12,
                },
            }),
        ];

        // Matches 446s video + 446s audio (13,933,293 B), ignores 90s neighbors,
        // and maps 720x1280 vertical reel to nominal 720p.
        expect(selectPageVideos([reelFrame], observed)).toEqual({
            hasOffscreenVideo: false,
            videos: [
                {
                    id: "direct:https://cdn.example.com/reel-main-video.mp4",
                    isPlaying: true,
                    currentResolution: 720,
                    source: {
                        kind: "direct",
                        url: "https://cdn.example.com/reel-main-video.mp4",
                        durationSeconds: 446.19,
                        videoHeight: 720,
                        sizeBytes: 13_933_293,
                    },
                },
            ],
        });

        // A muxed MP4 track (both video and audio inside one file) does not add separate audio bytes.
        const muxedTrack = makeProgressiveTrack("https://cdn.example.com/muxed.mp4", {
            observedAt: 300,
            observedBytes: 1_500_000,
            totalBytes: 15_000_000,
            probe: {
                probed: true,
                role: "muxed",
                durationSeconds: 446.1,
                width: 720,
                height: 1280,
            },
        });
        expect(selectPageVideos([reelFrame], [muxedTrack, observed[1]!]).videos).toMatchObject([
            {
                source: {
                    url: "https://cdn.example.com/muxed.mp4",
                    sizeBytes: 15_000_000,
                },
            },
        ]);
    });

    test("flags hasProtectedVideo only when an unestimable visible or playing DRM video is present", () => {
        const drmFrame = makeFrame({
            frameUrl: "https://stream.example.com/watch",
            videos: [
                makeVideo({
                    currentSrc: "blob:https://stream.example.com/drm",
                    isPlaying: true,
                    hasMediaKeys: true,
                    viewportRatio: 1,
                }),
            ],
        });

        // Opaque DRM player (no manifest or progressive track) flags hasProtectedVideo.
        expect(selectPageVideos([drmFrame], [])).toEqual({
            videos: [],
            hasOffscreenVideo: false,
            hasProtectedVideo: true,
        });

        // Standard DRM manifest (e.g. DASH with ContentProtection) still estimates normally.
        const withDashManifest = selectPageVideos(
            [drmFrame],
            [makeObserved("https://cdn.example.com/drm.mpd", { kind: "dash", observedAt: 10 })],
        );
        expect(withDashManifest.videos).toHaveLength(1);
        expect(withDashManifest.hasProtectedVideo).toBeUndefined();

        // Off-screen paused DRM video does not flag hasProtectedVideo.
        const offscreenDrmFrame = makeFrame({
            videos: [
                makeVideo({
                    currentSrc: "blob:https://stream.example.com/offscreen-drm",
                    isPlaying: false,
                    hasMediaKeys: true,
                    viewportRatio: 0,
                }),
            ],
        });
        expect(selectPageVideos([offscreenDrmFrame], [])).toEqual({
            videos: [],
            hasOffscreenVideo: false,
        });

        // Visible DRM video takes priority over an off-screen estimable neighbor.
        const mixedFrame = makeFrame({
            videos: [
                makeVideo({
                    currentSrc: "blob:https://stream.example.com/drm",
                    isPlaying: false,
                    hasMediaKeys: true,
                    viewportRatio: 0.8,
                }),
                makeVideo({
                    sources: [{ url: "https://cdn.example.com/offscreen.mp4" }],
                    isPlaying: false,
                    viewportRatio: 0,
                }),
            ],
        });
        expect(selectPageVideos([mixedFrame], [])).toEqual({
            videos: [],
            hasOffscreenVideo: false,
            hasProtectedVideo: true,
        });
    });
});
