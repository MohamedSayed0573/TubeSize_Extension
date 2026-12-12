import { describe, expect, test } from "bun:test";

import {
    scanPageVideos,
    selectPageVideos,
} from "@/entrypoints/background/pageVideos/selectPageVideos";

import { makeFrame, makeObserved, makeVideo } from "./helpers";

describe("selectPageVideos", () => {
    test("orders page videos by page position instead of playback state or visible area", () => {
        const firstVideo = makeVideo({
            currentSrc: "https://cdn.example.com/first.mp4",
            durationSeconds: 30,
            title: "First Clip",
            order: 0,
            viewportRatio: 0.5,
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
            viewportRatio: 0.5,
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

        expect(selectPageVideos([mainFrame, embedFrame], []).map((video) => video.id)).toEqual([
            "direct:https://cdn.example.com/first.mp4",
            "embed:https://youtube.com/watch?v=yaodD79Q4iE",
            "direct:https://cdn.example.com/playing.mp4",
        ]);

        // Main-frame candidates come before subframe ones, even when the
        // subframe player is playing and the main-frame clip is not.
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
            ],
        });

        expect(
            selectPageVideos([mainFrameClip, subframePlayer], []).map((video) => video.id),
        ).toEqual([
            "direct:https://cdn.example.com/first.mp4",
            "direct:https://cdn.example.com/subframe.mp4",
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
            ),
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
            ),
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

        expect(selectPageVideos(mseFrames, hlsObserved)).toEqual([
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
            ]),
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
        expect(selectPageVideos(switchedFrames, switchedObserved)).toMatchObject([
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
        expect(selectPageVideos(muxFrames, muxObserved)).toMatchObject([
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

        expect(result).toEqual([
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

        expect(result).toEqual([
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

    test("pairs a source-less MSE player with ranked progressive tracks", () => {
        const frames = [
            makeFrame({
                frameUrl: "https://www.facebook.com/reel/1",
                videos: [
                    makeVideo({
                        durationSeconds: 1051,
                        videoWidth: 1280,
                        videoHeight: 720,
                        isPlaying: true,
                        title: "Reel",
                    }),
                ],
            }),
        ];
        const observed = [
            makeObserved("https://video.example.com/t/audio.mp4?bytestart=0&byteend=1", {
                kind: "progressive",
                track: "audio",
                mediaGroup: "reel-1",
                hits: 7,
                streamedBytes: 234_769,
            }),
            makeObserved("https://video.example.com/t/preview-b.mp4", {
                kind: "progressive",
                track: "video",
                mediaGroup: "other-reel",
                hits: 2,
                streamedBytes: 202_842,
            }),
            makeObserved("https://video.example.com/t/video.mp4?bytestart=0&byteend=1", {
                kind: "progressive",
                track: "video",
                mediaGroup: "reel-1",
                hits: 5,
                streamedBytes: 1_645_742,
            }),
            makeObserved("https://video.example.com/t/preview-a.mp4", {
                kind: "progressive",
                track: "video",
                mediaGroup: "other-reel",
                hits: 2,
                streamedBytes: 202_404,
            }),
        ];

        expect(selectPageVideos(frames, observed)).toEqual([
            {
                id: "direct:https://video.example.com/t/video.mp4?bytestart=0&byteend=1",
                source: {
                    kind: "direct",
                    url: "https://video.example.com/t/video.mp4?bytestart=0&byteend=1",
                    additionalUrls: ["https://video.example.com/t/audio.mp4?bytestart=0&byteend=1"],
                    durationSeconds: 1051,
                    videoHeight: 720,
                },
                title: "Reel",
                isPlaying: true,
                currentResolution: 720,
            },
        ]);
    });

    test("keeps one direct candidate when the same progressive file is also a <video> source", () => {
        const result = selectPageVideos(
            [
                makeFrame({
                    videos: [
                        makeVideo({
                            currentSrc: "https://cdn.example.com/clip.mp4",
                            durationSeconds: 45,
                            videoHeight: 720,
                            isPlaying: true,
                        }),
                    ],
                }),
            ],
            [
                makeObserved("https://cdn.example.com/clip.mp4", {
                    kind: "progressive",
                    hits: 3,
                    streamedBytes: 900,
                }),
            ],
        );

        expect(result).toEqual([
            {
                id: "direct:https://cdn.example.com/clip.mp4",
                isPlaying: true,
                currentResolution: 720,
                source: {
                    kind: "direct",
                    url: "https://cdn.example.com/clip.mp4",
                    durationSeconds: 45,
                    videoHeight: 720,
                },
            },
        ]);
    });

    test("prefers the video title, then a meaningful page title, and ignores the bare site name", () => {
        const titled = selectPageVideos(
            [
                makeFrame({
                    frameUrl: "https://www.facebook.com/reel/1",
                    pageTitle: "Facebook",
                    videos: [
                        makeVideo({
                            currentSrc: "https://cdn.example.com/clip.mp4",
                            title: "Reel caption",
                        }),
                    ],
                }),
            ],
            [],
        );
        expect(titled[0]?.title).toBe("Reel caption");

        const pageTitle = selectPageVideos(
            [
                makeFrame({
                    frameUrl: "https://blog.example.com/post",
                    pageTitle: "How to size a video",
                    videos: [
                        makeVideo({
                            currentSrc: "https://cdn.example.com/clip.mp4",
                        }),
                    ],
                }),
            ],
            [],
        );
        expect(pageTitle[0]?.title).toBe("How to size a video");

        const siteName = selectPageVideos(
            [
                makeFrame({
                    frameUrl: "https://www.facebook.com/reel/1",
                    pageTitle: "Facebook",
                    videos: [
                        makeVideo({
                            currentSrc: "https://cdn.example.com/clip.mp4",
                        }),
                    ],
                }),
            ],
            [],
        );
        expect(siteName[0]?.title).toBeUndefined();

        // A feed's single page title cannot describe every player.
        const feed = selectPageVideos(
            [
                makeFrame({
                    frameUrl: "https://www.facebook.com/reel/1",
                    pageTitle: "Feed page",
                    videos: [
                        makeVideo({
                            currentSrc: "https://cdn.example.com/idle.mp4",
                            order: 0,
                        }),
                        makeVideo({
                            currentSrc: "https://cdn.example.com/active.mp4",
                            isPlaying: true,
                            order: 1,
                        }),
                    ],
                }),
            ],
            [],
        );
        expect(feed.map((video) => video.title)).toEqual([undefined, undefined]);
    });

    test("keeps viewport or playing videos and drops off-screen preloads", () => {
        const visibleOnly = selectPageVideos(
            [
                makeFrame({
                    videos: [
                        makeVideo({
                            currentSrc: "https://cdn.example.com/offscreen.mp4",
                            viewportRatio: 0,
                        }),
                        makeVideo({
                            currentSrc: "https://cdn.example.com/visible.mp4",
                            viewportRatio: 0.8,
                        }),
                        makeVideo({
                            currentSrc: "https://cdn.example.com/preload.mp4",
                            viewportRatio: 0.1,
                        }),
                    ],
                }),
            ],
            [],
        );
        expect(visibleOnly.map((video) => video.id)).toEqual([
            "direct:https://cdn.example.com/visible.mp4",
        ]);

        const twoVisible = selectPageVideos(
            [
                makeFrame({
                    videos: [
                        makeVideo({
                            currentSrc: "https://cdn.example.com/top.mp4",
                            viewportRatio: 0.6,
                        }),
                        makeVideo({
                            currentSrc: "https://cdn.example.com/bottom.mp4",
                            viewportRatio: 0.5,
                        }),
                    ],
                }),
            ],
            [],
        );
        expect(twoVisible.map((video) => video.id)).toEqual([
            "direct:https://cdn.example.com/top.mp4",
            "direct:https://cdn.example.com/bottom.mp4",
        ]);

        // Playing off-screen players (e.g. Picture-in-Picture) are never dropped.
        const playingOffscreen = selectPageVideos(
            [
                makeFrame({
                    videos: [
                        makeVideo({
                            currentSrc: "https://cdn.example.com/pip.mp4",
                            isPlaying: true,
                            viewportRatio: 0,
                        }),
                        makeVideo({
                            currentSrc: "https://cdn.example.com/visible.mp4",
                            viewportRatio: 0.7,
                        }),
                    ],
                }),
            ],
            [],
        );
        expect(playingOffscreen.map((video) => video.id)).toEqual([
            "direct:https://cdn.example.com/pip.mp4",
            "direct:https://cdn.example.com/visible.mp4",
        ]);
    });

    test("drops off-screen preloads when nothing is visible or playing", () => {
        const result = selectPageVideos(
            [
                makeFrame({
                    videos: [
                        makeVideo({
                            currentSrc: "https://cdn.example.com/a.mp4",
                            viewportRatio: 0,
                        }),
                        makeVideo({
                            currentSrc: "https://cdn.example.com/b.mp4",
                            viewportRatio: 0,
                        }),
                    ],
                }),
            ],
            [],
        );
        expect(result).toEqual([]);
    });

    test("keeps a paused page video that only partly touches the viewport", () => {
        const result = selectPageVideos(
            [
                makeFrame({
                    videos: [
                        makeVideo({
                            currentSrc: "https://cdn.example.com/paused.mp4",
                            title: "Paused Clip",
                            viewportRatio: 0.1,
                        }),
                    ],
                }),
            ],
            [],
        );
        expect(result.map((video) => video.id)).toEqual([
            "direct:https://cdn.example.com/paused.mp4",
        ]);
    });

    test("shows no page video on a photo post whose videos are all off-screen", () => {
        // Instagram keeps neighbouring feed/reel players mounted off-screen and
        // Meta preloads their progressive tracks. A photo post with no player in
        // the viewport must resolve to nothing instead of the preloaded tracks.
        const result = selectPageVideos(
            [
                makeFrame({
                    frameUrl: "https://www.instagram.com/p/photo/",
                    videos: [
                        makeVideo({
                            currentSrc: "blob:https://www.instagram.com/previous",
                            durationSeconds: 30,
                            title: "Previous Reel",
                            viewportRatio: 0,
                        }),
                        makeVideo({
                            currentSrc: "blob:https://www.instagram.com/next",
                            durationSeconds: 12,
                            title: "Next Reel",
                            viewportRatio: 0,
                        }),
                    ],
                }),
            ],
            [
                makeObserved("https://video.example.com/previous-video.mp4", {
                    kind: "progressive",
                    track: "video",
                    mediaGroup: "previous",
                    durationSeconds: 30,
                    streamedBytes: 9_000_000,
                }),
                makeObserved("https://video.example.com/previous-audio.mp4", {
                    kind: "progressive",
                    track: "audio",
                    mediaGroup: "previous",
                    durationSeconds: 30,
                    streamedBytes: 1_000_000,
                }),
            ],
        );
        expect(result).toEqual([]);
    });

    test("uses the most visible MSE player for title and resolution", () => {
        const result = selectPageVideos(
            [
                makeFrame({
                    frameUrl: "https://www.instagram.com/reel/1",
                    videos: [
                        makeVideo({
                            currentSrc: "blob:https://www.instagram.com/1",
                            title: "Top reel",
                            videoHeight: 720,
                            viewportRatio: 0.3,
                        }),
                        makeVideo({
                            currentSrc: "blob:https://www.instagram.com/2",
                            title: "Active reel",
                            videoHeight: 1080,
                            viewportRatio: 0.9,
                        }),
                    ],
                }),
            ],
            [
                makeObserved("https://video.example.com/active-video.mp4", {
                    kind: "progressive",
                    track: "video",
                    mediaGroup: "active",
                    streamedBytes: 2_000_000,
                }),
                makeObserved("https://video.example.com/active-audio.mp4", {
                    kind: "progressive",
                    track: "audio",
                    mediaGroup: "active",
                    streamedBytes: 300_000,
                }),
            ],
        );

        expect(result).toHaveLength(1);
        expect(result[0]?.title).toBe("Active reel");
        expect(result[0]?.currentResolution).toBe(1080);
    });

    test("matches the MSE track group to the visible player after scrolling back to it", () => {
        const result = selectPageVideos(
            [
                makeFrame({
                    videos: [
                        makeVideo({
                            currentSrc: "blob:https://www.instagram.com/visible",
                            durationSeconds: 30,
                            title: "Reel One",
                            videoHeight: 720,
                            viewportRatio: 0.9,
                        }),
                        makeVideo({
                            currentSrc: "blob:https://www.instagram.com/previous",
                            durationSeconds: 90,
                            title: "Reel Two",
                            viewportRatio: 0,
                        }),
                    ],
                }),
            ],
            [
                // The previously watched reel streamed far more bytes overall.
                makeObserved("https://video.example.com/two-video.mp4", {
                    kind: "progressive",
                    track: "video",
                    mediaGroup: "two",
                    durationSeconds: 90,
                    hits: 20,
                    streamedBytes: 9_000_000,
                }),
                makeObserved("https://video.example.com/two-audio.mp4", {
                    kind: "progressive",
                    track: "audio",
                    mediaGroup: "two",
                    durationSeconds: 90,
                    hits: 20,
                    streamedBytes: 1_000_000,
                }),
                makeObserved("https://video.example.com/one-video.mp4", {
                    kind: "progressive",
                    track: "video",
                    mediaGroup: "one",
                    durationSeconds: 30,
                    hits: 3,
                    streamedBytes: 700_000,
                }),
                makeObserved("https://video.example.com/one-audio.mp4", {
                    kind: "progressive",
                    track: "audio",
                    mediaGroup: "one",
                    durationSeconds: 30,
                    hits: 3,
                    streamedBytes: 80_000,
                }),
            ],
        );

        expect(result).toHaveLength(1);
        expect(result[0]?.title).toBe("Reel One");
        expect(result[0]?.source).toMatchObject({
            kind: "direct",
            url: "https://video.example.com/one-video.mp4",
            additionalUrls: ["https://video.example.com/one-audio.mp4"],
        });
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

        const [video] = selectPageVideos([mainFrame, embedFrame], []);
        expect(video?.currentResolution).toBe(1080);
    });
});

describe("scanPageVideos", () => {
    test("flags off-screen videos when no video is in the viewport", () => {
        const scan = scanPageVideos(
            [
                makeFrame({
                    videos: [
                        makeVideo({
                            currentSrc: "https://cdn.example.com/preloaded.mp4",
                            viewportRatio: 0,
                        }),
                    ],
                }),
            ],
            [],
        );
        expect(scan).toEqual({ videos: [], hasOffscreenVideo: true });
    });

    test("does not flag off-screen videos when a visible one is listed", () => {
        const scan = scanPageVideos(
            [
                makeFrame({
                    videos: [
                        makeVideo({
                            currentSrc: "https://cdn.example.com/visible.mp4",
                            viewportRatio: 0.8,
                        }),
                        makeVideo({
                            currentSrc: "https://cdn.example.com/preloaded.mp4",
                            viewportRatio: 0,
                        }),
                    ],
                }),
            ],
            [],
        );
        expect(scan.videos.map((video) => video.id)).toEqual([
            "direct:https://cdn.example.com/visible.mp4",
        ]);
        expect(scan.hasOffscreenVideo).toBe(false);
    });

    test("reports no video when the page mounts none", () => {
        expect(scanPageVideos([makeFrame()], [])).toEqual({
            videos: [],
            hasOffscreenVideo: false,
        });
    });
});
