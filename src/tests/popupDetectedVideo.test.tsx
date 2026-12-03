import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import type { MediaEstimate } from "@app-types/platforms.types";
import type { DetectedVideo } from "@app-types/types";
import Popup from "@pages/popup/popup";

import { clearDatabaseData } from "@/db";
import { setLanguage } from "@/i18n/language";
import { onBackgroundMessage } from "@/messaging";

import { renderApp, screen, waitFor } from "./render";

describe("popup embedded and generic video detection", () => {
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

    function stubActiveTab(url: string, id = 42) {
        const tabsSpy = spyOn(globalThis.chrome.tabs, "query").mockImplementation((async () => [
            { id, url, active: true },
        ]) as unknown as typeof chrome.tabs.query);
        cleanups.push(() => tabsSpy.mockRestore());
    }

    test("falls back to UnsupportedPage when detection returns none on a non-platform page", async () => {
        stubActiveTab("https://example.com/article");
        cleanups.push(
            onBackgroundMessage("detectTabVideo", () => ({
                success: true,
                data: { status: "none" },
            })),
        );

        renderApp(<Popup />);

        expect(await screen.findByText("Size estimates unavailable")).toBeInTheDocument();
    });

    test("renders a detected generic video and displays Video fallback instead of 0p", async () => {
        stubActiveTab("https://example.com/clip");
        const directVideo: DetectedVideo = {
            id: "direct:https://cdn.example.com/clip.mp4",
            source: { kind: "direct", url: "https://cdn.example.com/clip.mp4" },
            isPlaying: false,
        };

        cleanups.push(
            onBackgroundMessage("detectTabVideo", () => ({
                success: true,
                data: { status: "video", video: directVideo },
            })),
            onBackgroundMessage("estimateMedia", ({ data }) => {
                expect(data.generic?.kind).toBe("direct");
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
        expect(screen.getAllByText("Video").length).toBeGreaterThanOrEqual(1);
        expect(screen.queryByText(/0p/)).not.toBeInTheDocument();
        expect(screen.queryByText("Current")).not.toBeInTheDocument();
    });

    test("routes embedded YouTube video through estimateMedia and marks current resolution", async () => {
        stubActiveTab("https://blog.example.com/embed-post");
        const embedVideo: DetectedVideo = {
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
            onBackgroundMessage("detectTabVideo", () => ({
                success: true,
                data: { status: "video", video: embedVideo },
            })),
            onBackgroundMessage("estimateMedia", ({ data }) => {
                expect(data.url).toBe("https://youtube.com/watch?v=yaodD79Q4iE");
                expect(data.generic).toBeUndefined();
                return {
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
                };
            }),
        );

        renderApp(<Popup />);

        expect(await screen.findByText(/90 MB/)).toBeInTheDocument();
        expect(screen.getByText("Embedded YouTube Demo")).toBeInTheDocument();
        expect(screen.getByText("Current")).toBeInTheDocument();
    });

    test("renders PlayVideoPrompt in English and Arabic RTL when multiple idle videos exist", async () => {
        stubActiveTab("https://blog.example.com/multi-idle");
        cleanups.push(
            onBackgroundMessage("detectTabVideo", () => ({
                success: true,
                data: { status: "multiple_idle" },
            })),
        );

        const { unmount } = renderApp(<Popup />);

        expect(await screen.findByText("Multiple videos detected")).toBeInTheDocument();
        expect(screen.getByText("Usage tracking is enabled.")).toBeInTheDocument();

        unmount();
        await setLanguage("ar");
        renderApp(<Popup />);

        await waitFor(() => {
            expect(document.documentElement).toHaveAttribute("dir", "rtl");
            expect(screen.getByText(/تم اكتشاف عدة فيديوهات/)).toBeInTheDocument();
        });
    });
});
