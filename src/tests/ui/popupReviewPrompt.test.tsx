import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";

import type { MediaEstimate, PlaylistEstimate } from "@app-types/platforms.types";
import type { PageVideo } from "@app-types/types";
import Popup from "@pages/popup/popup";
import { saveSettings } from "@shared/extension/settings";
import { within } from "@testing-library/react";
import { fakeBrowser } from "@webext-core/fake-browser";
import { storage } from "@wxt-dev/storage";

import { clearDatabaseData } from "@/db";
import { setLanguage } from "@/i18n/language";
import { onBackgroundMessage } from "@/messaging";
import { savePopupPrefs } from "@/ui/popupPrefs";

import { renderApp, screen, waitFor } from "../render";

const DAY_MS = 24 * 60 * 60 * 1000;
const BASE_TIME = new Date("2026-06-10T12:00:00.000Z").getTime();
const CHROME_STORE_URL =
    "https://chromewebstore.google.com/detail/tubesize/bdpkcpbkonollfbgcnkknkjdbfpacnoi";
const YOUTUBE_WATCH_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const YOUTUBE_PLAYLIST_URL = "https://www.youtube.com/playlist?list=PLcourse00001";

const SAMPLE_VIDEO_ESTIMATE: MediaEstimate = {
    platform: "youtube",
    contentType: "vod",
    title: "Test Video",
    durationSeconds: 600,
    formats: [
        {
            kind: "vod",
            resolution: 1080,
            formatId: 399,
            codec: "av01",
            fps: 30,
            sizeBytes: 60_000_000,
            sizePerSecondBytes: 100_000,
        },
    ],
};

const SAMPLE_PLAYLIST_ESTIMATE: PlaylistEstimate = {
    playlistId: "PLcourse00001",
    title: "Architecture Course",
    durationSeconds: 1800,
    hasAudio: true,
    counts: { discovered: 3, estimated: 2, skipped: 1, truncated: false },
    formats: [
        {
            resolution: 1080,
            videoCount: 1,
            videoSizeBytes: 100_000_000,
            audioSizeBytes: 10_000_000,
            durationSeconds: 600,
        },
    ],
};

describe("popup review prompt and footer rate link", () => {
    const cleanups: Array<() => void> = [];

    beforeEach(async () => {
        setSystemTime(new Date(BASE_TIME));
        fakeBrowser.runtime.getManifest = () =>
            ({ version: "3.1.0" }) as ReturnType<typeof fakeBrowser.runtime.getManifest>;
        await storage.setItem("local:lastSeenVersion", "3.1.0");
        await setLanguage("en");
        await saveSettings({ advancedView: false });
        await savePopupPrefs({ includeAudio: true });
        await clearDatabaseData();
    });

    afterEach(async () => {
        while (cleanups.length > 0) cleanups.pop()?.();
        setSystemTime();
        await setLanguage("en");
        await clearDatabaseData();
    });

    function stubActiveTab(url: string, id = 42) {
        const spy = spyOn(globalThis.chrome.tabs, "query").mockImplementation((async () => [
            { id, url, active: true },
        ]) as unknown as typeof chrome.tabs.query);
        cleanups.push(() => spy.mockRestore());
    }

    function stubYoutubeEstimate(estimate: MediaEstimate = SAMPLE_VIDEO_ESTIMATE) {
        stubActiveTab(YOUTUBE_WATCH_URL);
        cleanups.push(
            onBackgroundMessage("estimateMedia", () => ({
                success: true,
                data: estimate,
            })),
        );
    }

    test("seeds first-seen timestamp on first open and stays hidden", async () => {
        stubYoutubeEstimate();
        expect(await storage.getItem<number>("local:reviewFirstSeenAt")).toBeNull();

        renderApp(<Popup />);

        expect(await screen.findByText("1080p")).toBeInTheDocument();
        await waitFor(async () => {
            expect(await storage.getItem<number>("local:reviewFirstSeenAt")).toBe(BASE_TIME);
        });
        expect(screen.queryByText("Enjoying TubeSize?")).not.toBeInTheDocument();
    });

    test("stays hidden before 7 days and appears at 7 days with a ready single-video estimate", async () => {
        stubYoutubeEstimate();
        await storage.setItem("local:reviewFirstSeenAt", BASE_TIME - 6 * DAY_MS);

        const { unmount } = renderApp(<Popup />);
        expect(await screen.findByText("1080p")).toBeInTheDocument();
        expect(screen.queryByText("Enjoying TubeSize?")).not.toBeInTheDocument();

        unmount();
        setSystemTime(new Date(BASE_TIME + DAY_MS));

        renderApp(<Popup />);
        expect(await screen.findByText("Enjoying TubeSize?")).toBeInTheDocument();
        expect(
            screen.getByText("A quick rating on the Chrome Web Store helps others find it."),
        ).toBeInTheDocument();
    });

    test("appears for a ready playlist estimate and a ready detected page-video estimate", async () => {
        await storage.setItem("local:reviewFirstSeenAt", BASE_TIME - 8 * DAY_MS);

        stubActiveTab(YOUTUBE_PLAYLIST_URL);
        cleanups.push(
            onBackgroundMessage("estimatePlaylist", ({ data }) => ({
                success: true,
                data: data.intent === "peek" ? SAMPLE_PLAYLIST_ESTIMATE : SAMPLE_PLAYLIST_ESTIMATE,
            })),
        );

        const { unmount } = renderApp(<Popup />);
        expect(await screen.findByText("1080p")).toBeInTheDocument();
        expect(await screen.findByText("Enjoying TubeSize?")).toBeInTheDocument();

        unmount();
        while (cleanups.length > 0) cleanups.pop()?.();

        stubActiveTab("https://example.com/clip");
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
            onBackgroundMessage("estimateMedia", () => ({
                success: true,
                data: {
                    platform: "generic",
                    contentType: "vod",
                    durationSeconds: 0,
                    formats: [
                        {
                            kind: "vod",
                            formatId: 0,
                            resolution: 720,
                            sizeBytes: 25_000_000,
                            sizePerSecondBytes: 0,
                        },
                    ],
                },
            })),
        );

        renderApp(<Popup />);
        expect(await screen.findByText("720p")).toBeInTheDocument();
        expect(await screen.findByText("Enjoying TubeSize?")).toBeInTheDocument();
    });

    test("stays hidden on estimate error, while loading, on unsupported URL, and on no-video view", async () => {
        await storage.setItem("local:reviewFirstSeenAt", BASE_TIME - 8 * DAY_MS);

        // 1. Estimate error
        stubActiveTab(YOUTUBE_WATCH_URL);
        cleanups.push(
            onBackgroundMessage("estimateMedia", () => ({
                success: false,
                errorCode: "network_error",
                message: "Network failed",
            })),
        );
        {
            const { unmount } = renderApp(<Popup />);
            expect(await screen.findByRole("button", { name: "Retry" })).toBeInTheDocument();
            expect(screen.queryByText("Enjoying TubeSize?")).not.toBeInTheDocument();
            unmount();
        }
        while (cleanups.length > 0) cleanups.pop()?.();

        // 2. While loading
        stubActiveTab(YOUTUBE_WATCH_URL);
        cleanups.push(onBackgroundMessage("estimateMedia", () => new Promise(() => {})));
        {
            const { unmount } = renderApp(<Popup />);
            expect(await screen.findByText("Tracking active")).toBeInTheDocument();
            expect(screen.queryByText("1080p")).not.toBeInTheDocument();
            expect(screen.queryByText("Enjoying TubeSize?")).not.toBeInTheDocument();
            unmount();
        }
        while (cleanups.length > 0) cleanups.pop()?.();

        // 3. Unsupported URL error
        stubActiveTab(YOUTUBE_WATCH_URL);
        cleanups.push(
            onBackgroundMessage("estimateMedia", () => ({
                success: false,
                errorCode: "unsupported_url",
                message: "Unsupported URL",
            })),
        );
        {
            const { unmount } = renderApp(<Popup />);
            expect(await screen.findByText("Unsupported page")).toBeInTheDocument();
            expect(screen.queryByText("Enjoying TubeSize?")).not.toBeInTheDocument();
            unmount();
        }
        while (cleanups.length > 0) cleanups.pop()?.();

        // 4. No-video view
        stubActiveTab("https://example.com/article");
        cleanups.push(
            onBackgroundMessage("scanTabVideos", () => ({
                success: true,
                data: { videos: [], hasOffscreenVideo: false },
            })),
        );
        renderApp(<Popup />);
        expect(await screen.findByText("No video found")).toBeInTheDocument();
        expect(screen.queryByText("Enjoying TubeSize?")).not.toBeInTheDocument();
    });

    test("Changelog Notice takes precedence over Review Prompt when both are due", async () => {
        await storage.setItem("local:lastSeenVersion", "3.0.9");
        await storage.setItem("local:reviewFirstSeenAt", BASE_TIME - 8 * DAY_MS);
        stubYoutubeEstimate();

        renderApp(<Popup />);

        expect(await screen.findByText("New release v3.1.0")).toBeInTheDocument();
        expect(await screen.findByText("1080p")).toBeInTheDocument();
        expect(screen.queryByText("Enjoying TubeSize?")).not.toBeInTheDocument();
    });

    test("waits for Changelog Notice check to resolve before showing Review Prompt", async () => {
        await storage.setItem("local:lastSeenVersion", "3.0.9");
        await storage.setItem("local:reviewFirstSeenAt", BASE_TIME - 8 * DAY_MS);
        stubYoutubeEstimate();

        const realGet = fakeBrowser.storage.local.get.bind(fakeBrowser.storage.local) as (
            keys?: string | string[] | Record<string, unknown> | null,
        ) => Promise<Record<string, unknown>>;
        let releaseChangelogRead: (() => void) | undefined;
        const changelogGate = new Promise<void>((resolve) => {
            releaseChangelogRead = resolve;
        });

        const getSpy = spyOn(fakeBrowser.storage.local, "get").mockImplementation(((
            keys?: string | string[] | Record<string, unknown> | null,
        ) => {
            const isLastSeenRead =
                keys === "lastSeenVersion" ||
                (Array.isArray(keys) && keys.includes("lastSeenVersion")) ||
                (typeof keys === "object" && keys !== null && "lastSeenVersion" in keys);
            if (isLastSeenRead) {
                return changelogGate.then(() => realGet(keys));
            }
            return realGet(keys);
        }) as typeof fakeBrowser.storage.local.get);
        cleanups.push(() => getSpy.mockRestore());

        renderApp(<Popup />);

        expect(await screen.findByText("1080p")).toBeInTheDocument();
        expect(screen.queryByText("Enjoying TubeSize?")).not.toBeInTheDocument();

        releaseChangelogRead?.();
        expect(await screen.findByText("New release v3.1.0")).toBeInTheDocument();
        expect(screen.queryByText("Enjoying TubeSize?")).not.toBeInTheDocument();
    });

    test("clicking Rate TubeSize in the prompt links to Chrome Web Store and hides permanently", async () => {
        await storage.setItem("local:reviewFirstSeenAt", BASE_TIME - 8 * DAY_MS);
        stubYoutubeEstimate();

        const { user, unmount } = renderApp(<Popup />);
        expect(await screen.findByText("Enjoying TubeSize?")).toBeInTheDocument();

        const promptBanner = screen.getByRole("status");
        const rateLink = within(promptBanner).getByRole("link", { name: "Rate TubeSize" });
        expect(rateLink).toHaveAttribute("href", CHROME_STORE_URL);
        expect(rateLink).toHaveAttribute("target", "_blank");
        expect(rateLink).toHaveAttribute("rel", "noreferrer");

        await user.click(rateLink);

        await waitFor(() => {
            expect(screen.queryByText("Enjoying TubeSize?")).not.toBeInTheDocument();
        });
        expect(await storage.getItem<boolean>("local:reviewPromptDismissed")).toBe(true);

        unmount();
        setSystemTime(new Date(BASE_TIME + 30 * DAY_MS));
        renderApp(<Popup />);
        expect(await screen.findByText("1080p")).toBeInTheDocument();
        expect(screen.queryByText("Enjoying TubeSize?")).not.toBeInTheDocument();
    });

    test("clicking Don't ask again hides the prompt permanently", async () => {
        await storage.setItem("local:reviewFirstSeenAt", BASE_TIME - 8 * DAY_MS);
        stubYoutubeEstimate();

        const { user, unmount } = renderApp(<Popup />);
        expect(await screen.findByText("Enjoying TubeSize?")).toBeInTheDocument();

        await user.click(screen.getByRole("button", { name: "Don't ask again" }));

        await waitFor(() => {
            expect(screen.queryByText("Enjoying TubeSize?")).not.toBeInTheDocument();
        });
        expect(await storage.getItem<boolean>("local:reviewPromptDismissed")).toBe(true);

        unmount();
        setSystemTime(new Date(BASE_TIME + 30 * DAY_MS));
        renderApp(<Popup />);
        expect(await screen.findByText("1080p")).toBeInTheDocument();
        expect(screen.queryByText("Enjoying TubeSize?")).not.toBeInTheDocument();
    });

    test("Remind later snoozes for 7 days and repeats without limit", async () => {
        await storage.setItem("local:reviewFirstSeenAt", BASE_TIME - 8 * DAY_MS);
        stubYoutubeEstimate();

        {
            const { user, unmount } = renderApp(<Popup />);
            expect(await screen.findByText("Enjoying TubeSize?")).toBeInTheDocument();
            await user.click(screen.getByRole("button", { name: "Remind later" }));

            await waitFor(() => {
                expect(screen.queryByText("Enjoying TubeSize?")).not.toBeInTheDocument();
            });
            unmount();
        }

        // +6 days: still hidden
        setSystemTime(new Date(BASE_TIME + 6 * DAY_MS));
        {
            const { unmount } = renderApp(<Popup />);
            expect(await screen.findByText("1080p")).toBeInTheDocument();
            expect(screen.queryByText("Enjoying TubeSize?")).not.toBeInTheDocument();
            unmount();
        }

        // +7 days: reappears, snooze a second time
        setSystemTime(new Date(BASE_TIME + 7 * DAY_MS));
        {
            const { user, unmount } = renderApp(<Popup />);
            expect(await screen.findByText("Enjoying TubeSize?")).toBeInTheDocument();
            await user.click(screen.getByRole("button", { name: "Remind later" }));
            await waitFor(() => {
                expect(screen.queryByText("Enjoying TubeSize?")).not.toBeInTheDocument();
            });
            unmount();
        }

        // +13 days: still hidden
        setSystemTime(new Date(BASE_TIME + 13 * DAY_MS));
        {
            const { unmount } = renderApp(<Popup />);
            expect(await screen.findByText("1080p")).toBeInTheDocument();
            expect(screen.queryByText("Enjoying TubeSize?")).not.toBeInTheDocument();
            unmount();
        }

        // +14 days: reappears again
        setSystemTime(new Date(BASE_TIME + 14 * DAY_MS));
        renderApp(<Popup />);
        expect(await screen.findByText("Enjoying TubeSize?")).toBeInTheDocument();
    });

    test("renders Arabic copy and RTL layout", async () => {
        await setLanguage("ar");
        await storage.setItem("local:reviewFirstSeenAt", BASE_TIME - 8 * DAY_MS);
        stubYoutubeEstimate();

        renderApp(<Popup />);

        expect(await screen.findByText("هل يعجبك TubeSize؟")).toBeInTheDocument();
        expect(
            screen.getByText("تقييم سريع على Chrome Web Store يساعد الآخرين في العثور عليه."),
        ).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "ذكّرني لاحقًا" })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "لا تسألني مرة أخرى" })).toBeInTheDocument();
        expect(document.documentElement).toHaveAttribute("dir", "rtl");
    });

    test("logs storage read failure and keeps prompt hidden without crashing Popup", async () => {
        stubYoutubeEstimate();
        const errorSpy = spyOn(console, "error").mockImplementation(() => {});
        const storageSpy = spyOn(fakeBrowser.storage.local, "get").mockImplementation(() =>
            Promise.reject(new Error("storage unavailable")),
        );
        cleanups.push(() => errorSpy.mockRestore());
        cleanups.push(() => storageSpy.mockRestore());

        renderApp(<Popup />);

        expect(await screen.findByText("1080p")).toBeInTheDocument();
        await waitFor(() => {
            expect(errorSpy).toHaveBeenCalledWith(
                "Failed to check review prompt eligibility",
                expect.any(Error),
            );
        });
        expect(screen.queryByText("Enjoying TubeSize?")).not.toBeInTheDocument();
    });

    test("Popup footer renders Rate TubeSize link alongside GitHub and Support", async () => {
        await storage.setItem("local:reviewFirstSeenAt", BASE_TIME);
        stubYoutubeEstimate();

        renderApp(<Popup />);
        expect(await screen.findByText("1080p")).toBeInTheDocument();

        const rateLink = screen.getByRole("link", { name: /Rate TubeSize/ });
        expect(rateLink).toHaveAttribute("href", CHROME_STORE_URL);
        expect(rateLink).toHaveAttribute("target", "_blank");
        expect(rateLink).toHaveAttribute("rel", "noreferrer");

        const storeImg = screen.getByAltText("Chrome Web Store");
        expect(storeImg).toHaveAttribute("src", "icons/chrome-web-store.svg");

        expect(screen.getByRole("link", { name: /GitHub/ })).toBeInTheDocument();
        expect(screen.getByRole("link", { name: /Support Me/ })).toBeInTheDocument();
    });
});
