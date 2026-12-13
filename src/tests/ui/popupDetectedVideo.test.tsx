import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import type { MediaEstimate } from "@app-types/platforms.types";
import type { PageVideo } from "@app-types/types";
import Popup from "@pages/popup/popup";
import { saveSettings } from "@shared/extension/settings";
import userEvent from "@testing-library/user-event";

import { clearDatabaseData } from "@/db";
import { setLanguage } from "@/i18n/language";
import { onBackgroundMessage, onTabMessage } from "@/messaging";

import { renderApp, screen } from "../render";

describe("popup target resolution and page video switcher", () => {
    const cleanups: Array<() => void> = [];

    beforeEach(async () => {
        await setLanguage("en");
        await clearDatabaseData();
    });

    afterEach(async () => {
        while (cleanups.length > 0) cleanups.pop()?.();
        await setLanguage("en");
        await clearDatabaseData();
    });

    function stubActiveTab(url: string, id?: number) {
        const tabsSpy = spyOn(globalThis.chrome.tabs, "query").mockImplementation((async () => [
            { id, url, active: true },
        ]) as unknown as typeof chrome.tabs.query);
        cleanups.push(() => tabsSpy.mockRestore());
    }

    test("renders unified no-video state with TrackingStatusBar in EN and Arabic RTL", async () => {
        stubActiveTab("https://example.com/article", 42);
        cleanups.push(
            onBackgroundMessage("scanTabVideos", () => ({
                success: true,
                data: { videos: [], hasOffscreenVideo: false },
            })),
        );

        const { unmount } = renderApp(<Popup />);

        expect(await screen.findByText("No video found")).toBeInTheDocument();
        expect(
            screen.getByText("Open a video or stream to see estimated data usage."),
        ).toBeInTheDocument();
        expect(await screen.findByText("Tracking active")).toBeInTheDocument();

        unmount();
        await setLanguage("ar");
        renderApp(<Popup />);

        expect(await screen.findByText("لم يتم العثور على فيديو")).toBeInTheDocument();
        expect(document.documentElement).toHaveAttribute("dir", "rtl");
        expect(await screen.findByText("التتبّع نشط")).toBeInTheDocument();
    });

    test("renders a single page video without a switcher and displays Video fallback instead of 0p", async () => {
        stubActiveTab("https://example.com/clip", 42);
        const directVideo: PageVideo = {
            id: "direct:https://cdn.example.com/clip.mp4",
            source: { kind: "direct", url: "https://cdn.example.com/clip.mp4" },
            isPlaying: false,
        };

        cleanups.push(
            onBackgroundMessage("scanTabVideos", () => ({
                success: true,
                data: { videos: [directVideo], hasOffscreenVideo: false },
            })),
            onBackgroundMessage("estimateMedia", ({ data }) => {
                expect(data.kind).toBe("generic");
                if (data.kind === "generic") expect(data.source.kind).toBe("direct");
                const estimate: MediaEstimate = {
                    platform: "generic",
                    contentType: "vod",
                    durationSeconds: 0,
                    formats: [
                        {
                            kind: "vod",
                            resolution: 0,
                            sizeBytes: 42_000_000,
                            sizePerSecondBytes: 0,
                        },
                    ],
                };
                return { success: true, data: estimate };
            }),
        );

        renderApp(<Popup />);

        expect(await screen.findByText(/42 MB/)).toBeInTheDocument();
        expect(screen.getAllByText("Video")[0]).toBeInTheDocument();
        expect(screen.queryByText(/0p/)).not.toBeInTheDocument();
        expect(screen.queryByText("Current")).not.toBeInTheDocument();
        expect(
            screen.queryByRole("navigation", { name: "Detected videos" }),
        ).not.toBeInTheDocument();
    });

    test("routes paused platform embed through estimateMedia without ever sending getCurrentResolution", async () => {
        stubActiveTab("https://blog.example.com/paused-embed", 42);
        let qualityRequests = 0;

        const pausedEmbed: PageVideo = {
            id: "embed:https://youtube.com/watch?v=yaodD79Q4iE",
            source: {
                kind: "platform-embed",
                url: "https://youtube.com/watch?v=yaodD79Q4iE",
            },
            title: "Paused YouTube Embed",
            isPlaying: false,
        };

        cleanups.push(
            onTabMessage("getCurrentResolution", () => {
                qualityRequests++;
                return 1080;
            }),
            onBackgroundMessage("scanTabVideos", () => ({
                success: true,
                data: { videos: [pausedEmbed], hasOffscreenVideo: false },
            })),
            onBackgroundMessage("estimateMedia", ({ data }) => {
                expect(data.kind).toBe("platform");
                if (data.kind === "platform") {
                    expect(data.url).toBe("https://youtube.com/watch?v=yaodD79Q4iE");
                }
                return {
                    success: true,
                    data: {
                        platform: "youtube",
                        contentType: "vod",
                        title: "Paused YouTube Embed",
                        durationSeconds: 300,
                        formats: [
                            {
                                kind: "vod",
                                resolution: 1080,
                                sizeBytes: 90_000_000,
                                sizePerSecondBytes: 300_000,
                            },
                        ],
                    },
                };
            }),
        );

        renderApp(<Popup />);

        expect(await screen.findByText(/90 MB/)).toBeInTheDocument();
        expect(screen.getByText("Paused YouTube Embed")).toBeInTheDocument();
        expect(screen.queryByText("Current")).not.toBeInTheDocument();
        expect(qualityRequests).toBe(0);
    });

    test("marks current resolution for a playing platform embed without querying tab resolution", async () => {
        stubActiveTab("https://blog.example.com/embed-post", 42);
        let qualityRequests = 0;

        const embedVideo: PageVideo = {
            id: "embed:https://youtube.com/watch?v=yaodD79Q4iE",
            source: {
                kind: "platform-embed",
                url: "https://youtube.com/watch?v=yaodD79Q4iE",
            },
            title: "Embedded YouTube Demo",
            isPlaying: true,
            currentResolution: 1080,
        };

        cleanups.push(
            onTabMessage("getCurrentResolution", () => {
                qualityRequests++;
                return 720;
            }),
            onBackgroundMessage("scanTabVideos", () => ({
                success: true,
                data: { videos: [embedVideo], hasOffscreenVideo: false },
            })),
            onBackgroundMessage("estimateMedia", () => ({
                success: true,
                data: {
                    platform: "youtube",
                    contentType: "vod",
                    title: "Embedded YouTube Demo",
                    durationSeconds: 300,
                    formats: [
                        {
                            kind: "vod",
                            resolution: 1080,
                            sizeBytes: 90_000_000,
                            sizePerSecondBytes: 300_000,
                        },
                    ],
                },
            })),
        );

        renderApp(<Popup />);

        expect(await screen.findByText(/90 MB/)).toBeInTheDocument();
        expect(screen.getByText("Current")).toBeInTheDocument();
        expect(qualityRequests).toBe(0);
    });

    test("shows anchored multi-video switcher, fetches on demand with caching, stays usable on error, and works in Arabic RTL", async () => {
        stubActiveTab("https://blog.example.com/multi-video", 42);

        const videos: PageVideo[] = [
            {
                id: "direct:https://cdn.example.com/clip-1.mp4",
                source: { kind: "direct", url: "https://cdn.example.com/clip-1.mp4" },
                title: "First Clip",
                isPlaying: false,
            },
            {
                id: "direct:https://cdn.example.com/broken.mp4",
                source: { kind: "direct", url: "https://cdn.example.com/broken.mp4" },
                title: "Broken Clip",
                isPlaying: false,
            },
            {
                id: "direct:https://cdn.example.com/clip-3.mp4",
                source: { kind: "direct", url: "https://cdn.example.com/clip-3.mp4" },
                title: "Third Clip",
                isPlaying: false,
            },
        ];

        const estimatedUrls: string[] = [];

        cleanups.push(
            onBackgroundMessage("scanTabVideos", () => ({
                success: true,
                data: { videos: videos, hasOffscreenVideo: false },
            })),
            onBackgroundMessage("estimateMedia", ({ data }) => {
                if (data.kind !== "generic") throw new Error("Expected generic request");
                estimatedUrls.push(data.source.url);
                if (data.source.url.endsWith("broken.mp4")) {
                    return {
                        success: false,
                        message: "403 Forbidden",
                        errorCode: "unavailable",
                    };
                }
                const sizeBytes = data.source.url.endsWith("clip-1.mp4") ? 25_000_000 : 60_000_000;
                return {
                    success: true,
                    data: {
                        platform: "generic",
                        contentType: "vod",
                        title: data.title,
                        durationSeconds: 0,
                        formats: [
                            {
                                kind: "vod",
                                resolution: 720,
                                sizeBytes,
                                sizePerSecondBytes: 0,
                            },
                        ],
                    },
                };
            }),
        );

        const { user, unmount } = renderApp(<Popup />, { gcTime: Infinity });

        // Video 1 renders immediately; videos 2 and 3 are NOT eagerly fetched.
        expect(await screen.findByText(/25 MB/)).toBeInTheDocument();
        expect(screen.getByText("First Clip")).toBeInTheDocument();
        expect(screen.getByText("1 / 3")).toBeInTheDocument();
        expect(estimatedUrls).toEqual(["https://cdn.example.com/clip-1.mp4"]);

        const nextButton = screen.getByRole("button", { name: "Next video" });
        const prevButton = screen.getByRole("button", { name: "Previous video" });

        // Step to video 2 (errors out): switcher stays mounted so user can step past it.
        await user.click(nextButton);
        expect(await screen.findByRole("alert")).toBeInTheDocument();
        expect(screen.getByText("2 / 3")).toBeInTheDocument();
        expect(screen.getByText("Broken Clip")).toBeInTheDocument();

        // Step to video 3.
        await user.click(nextButton);
        expect(await screen.findByText(/60 MB/)).toBeInTheDocument();
        expect(screen.getByText("3 / 3")).toBeInTheDocument();
        expect(screen.getByText("Third Clip")).toBeInTheDocument();

        // Wrap around back to video 1: served from TanStack Query cache without re-fetching.
        await user.click(nextButton);
        expect(await screen.findByText(/25 MB/)).toBeInTheDocument();
        expect(screen.getByText("1 / 3")).toBeInTheDocument();
        expect(estimatedUrls).toEqual([
            "https://cdn.example.com/clip-1.mp4",
            "https://cdn.example.com/broken.mp4",
            "https://cdn.example.com/clip-3.mp4",
        ]);

        // Stepping backwards wraps from 1 / 3 to 3 / 3 (also cached).
        await user.click(prevButton);
        expect(await screen.findByText(/60 MB/)).toBeInTheDocument();
        expect(screen.getByText("3 / 3")).toBeInTheDocument();

        unmount();

        // Arabic RTL labels and direction.
        await setLanguage("ar");
        renderApp(<Popup />);
        expect(
            await screen.findByRole("navigation", { name: "الفيديوهات المكتشفة" }),
        ).toBeInTheDocument();
        expect(document.documentElement).toHaveAttribute("dir", "rtl");
        expect(screen.getByRole("button", { name: "الفيديو السابق" })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "الفيديو التالي" })).toBeInTheDocument();
    });

    test("scans platform browse pages like twitch.tv/ so homepage streams are estimated instead of short-circuiting", async () => {
        stubActiveTab("https://www.twitch.tv/", 77);
        const scannedTabIds: number[] = [];

        cleanups.push(
            onBackgroundMessage("scanTabVideos", ({ data }) => {
                scannedTabIds.push(data.tabId);
                return {
                    success: true,
                    data: {
                        hasOffscreenVideo: false,
                        videos: [
                            {
                                id: "hls:https://usher.ttvnw.net/api/channel/hls/featured.m3u8",
                                source: {
                                    kind: "hls",
                                    url: "https://usher.ttvnw.net/api/channel/hls/featured.m3u8",
                                },
                                title: "Featured Stream",
                                isPlaying: true,
                                currentResolution: 1080,
                            },
                        ],
                    },
                };
            }),
            onBackgroundMessage("estimateMedia", ({ data }) => {
                expect(data.kind).toBe("generic");
                if (data.kind === "generic") expect(data.source.kind).toBe("hls");
                return {
                    success: true,
                    data: {
                        platform: "generic",
                        contentType: "live",
                        title: "Featured Stream",
                        formats: [
                            {
                                kind: "live",
                                resolution: 1080,
                                sizePerSecondBytes: 750_000,
                            },
                        ],
                    },
                };
            }),
        );

        renderApp(<Popup />);

        expect(await screen.findByText("Featured Stream")).toBeInTheDocument();
        expect(screen.getByText("Current")).toBeInTheDocument();
        expect(scannedTabIds).toEqual([77]);
    });

    test("renders localized offscreen-video state when mounted videos exist only outside the viewport", async () => {
        stubActiveTab("https://www.facebook.com/feed", 42);
        cleanups.push(
            onBackgroundMessage("scanTabVideos", () => ({
                success: true,
                data: { videos: [], hasOffscreenVideo: true },
            })),
        );

        const { unmount } = renderApp(<Popup />);

        expect(await screen.findByText("Scroll to a video")).toBeInTheDocument();
        expect(
            screen.getByText(
                "Videos on this page are off-screen. Scroll one into view to see its estimated data usage.",
            ),
        ).toBeInTheDocument();
        expect(screen.queryByText("No video found")).not.toBeInTheDocument();

        unmount();
        await setLanguage("ar");
        renderApp(<Popup />);

        expect(await screen.findByText("مرّر إلى فيديو")).toBeInTheDocument();
        expect(
            screen.getByText(
                "مقاطع الفيديو في هذه الصفحة خارج الشاشة. مرّر حتى يظهر أحدها لرؤية تقدير استهلاك البيانات.",
            ),
        ).toBeInTheDocument();
    });

    test("displays site-aware '<Site> Video' fallback title and supports Advanced View audio toggle for progressive MSE pairs", async () => {
        await saveSettings({ advancedView: true });
        cleanups.push(() => {
            void saveSettings({ advancedView: false });
        });

        stubActiveTab("https://www.facebook.com/watch", 42);
        const progressiveVideo: PageVideo = {
            id: "direct:https://cdn.example.com/reel-video.mp4",
            source: {
                kind: "direct",
                url: "https://cdn.example.com/reel-video.mp4",
                durationSeconds: 100,
                videoHeight: 1080,
                sizeBytes: 10_000_000,
                audio: {
                    url: "https://cdn.example.com/reel-audio.m4a",
                    sizeBytes: 2_000_000,
                },
            },
            isPlaying: true,
            currentResolution: 1080,
        };

        cleanups.push(
            onBackgroundMessage("scanTabVideos", () => ({
                success: true,
                data: { videos: [progressiveVideo], hasOffscreenVideo: false },
            })),
            onBackgroundMessage("estimateMedia", () => ({
                success: true,
                data: {
                    platform: "generic",
                    contentType: "vod",
                    durationSeconds: 100,
                    formats: [
                        {
                            kind: "vod",
                            resolution: 1080,
                            sizeBytes: 10_000_000,
                            sizePerSecondBytes: 100_000,
                        },
                    ],
                    audio: {
                        formatId: 0,
                        sizeBytes: 2_000_000,
                        bytesPerSecond: 20_000,
                        bitrate: 160_000,
                        itags: [],
                    },
                },
            })),
        );

        const user = userEvent.setup();
        renderApp(<Popup />);

        // Untitled generic video falls back to "<Site> Video"
        expect(await screen.findByText("Facebook Video")).toBeInTheDocument();
        // Combined video (10 MB) + audio (2 MB) = 12 MB with Include audio enabled by default
        expect(await screen.findByText("12 MB")).toBeInTheDocument();
        // Separate audio row in Advanced View
        expect(screen.getByText("2 MB")).toBeInTheDocument();

        const includeAudioSwitch = screen.getByRole("switch", { name: /include audio/i });
        await user.click(includeAudioSwitch);

        // Toggling Include audio off switches row size to video-only 10 MB
        expect(await screen.findByText("10 MB")).toBeInTheDocument();
    });

    test("renders localized protected-video state when an unestimable DRM video is detected", async () => {
        stubActiveTab("https://stream.example.com/watch/123", 42);
        cleanups.push(
            onBackgroundMessage("scanTabVideos", () => ({
                success: true,
                data: { videos: [], hasOffscreenVideo: false, hasProtectedVideo: true },
            })),
        );

        const { unmount } = renderApp(<Popup />);

        expect(await screen.findByText("DRM-protected video")).toBeInTheDocument();
        expect(
            screen.getByText(
                "This video uses DRM protection, so TubeSize can't estimate its data usage.",
            ),
        ).toBeInTheDocument();
        expect(screen.queryByText("No video found")).not.toBeInTheDocument();

        unmount();
        await setLanguage("ar");
        renderApp(<Popup />);

        expect(await screen.findByText("فيديو محمي بـ DRM")).toBeInTheDocument();
        expect(
            screen.getByText(
                "هذا الفيديو محمي بتقنية DRM، لذلك لا يمكن لـ TubeSize تقدير استهلاك بياناته.",
            ),
        ).toBeInTheDocument();
    });
});
