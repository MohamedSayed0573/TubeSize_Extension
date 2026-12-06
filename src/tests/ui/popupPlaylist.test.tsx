import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import type { PlaylistEstimateSnapshot, VodMediaEstimate } from "@app-types/platforms.types";
import { saveSettings, setPopupIncludeAudio } from "@lib/settings";
import Popup from "@pages/popup/popup";
import userEvent from "@testing-library/user-event";

import { clearDatabaseData } from "@/db";
import { setLanguage } from "@/i18n/language";
import { onBackgroundMessage } from "@/messaging";

import { renderApp, screen, waitFor } from "../render";

const PLAYLIST_URL = "https://www.youtube.com/playlist?list=PLcourse00001";
const WATCH_IN_PLAYLIST_URL =
    "https://www.youtube.com/watch?v=I82j7AzMU80&list=PLcourse00001&index=2";

const SAMPLE_VIDEO_ESTIMATE: VodMediaEstimate = {
    platform: "youtube",
    contentType: "vod",
    title: "Lecture 2: Seams",
    durationSeconds: 600,
    formats: [
        {
            kind: "vod",
            formatId: 399,
            resolution: 1080,
            sizeBytes: 50_000_000,
            sizePerSecondBytes: 83_333,
        },
    ],
};

function makeIdleSnapshot(): PlaylistEstimateSnapshot {
    return {
        playlistId: "PLcourse00001",
        status: "idle",
        durationSeconds: 0,
        hasAudio: false,
        counts: {
            discovered: 0,
            estimated: 0,
            skipped: 0,
            truncated: false,
        },
        formats: [],
    };
}

function makeCompleteSnapshot(
    overrides: Partial<PlaylistEstimateSnapshot> = {},
): PlaylistEstimateSnapshot {
    return {
        playlistId: "PLcourse00001",
        status: "complete",
        title: "Architecture Course",
        durationSeconds: 1800,
        hasAudio: true,
        counts: {
            discovered: 3,
            estimated: 2,
            skipped: 1,
            truncated: false,
        },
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
                videoSizeBytes: 150_000_000,
                audioSizeBytes: 30_000_000,
                durationSeconds: 1800,
            },
        ],
        ...overrides,
    };
}

describe("popup playlist estimation UI", () => {
    const cleanups: Array<() => void> = [];

    function stubActiveTab(url: string, id = 1) {
        const spy = spyOn(globalThis.chrome.tabs, "query").mockImplementation((async () => [
            { id, url, active: true },
        ]) as unknown as typeof chrome.tabs.query);
        cleanups.push(() => spy.mockRestore());
    }

    beforeEach(async () => {
        await setLanguage("en");
        await saveSettings({ advancedView: false });
        await setPopupIncludeAudio(true);
        await clearDatabaseData();
    });

    afterEach(async () => {
        while (cleanups.length > 0) cleanups.pop()?.();
        await setLanguage("en");
        await saveSettings({ advancedView: false });
        await setPopupIncludeAudio(true);
        await clearDatabaseData();
    });

    test("starts idle with Estimate playlist CTA, then displays exact per-tier totals, N/M labels, MB/min, and Include audio toggle", async () => {
        stubActiveTab(PLAYLIST_URL);

        const intents: Array<string | undefined> = [];
        cleanups.push(
            onBackgroundMessage("estimatePlaylist", ({ data }) => {
                intents.push(data.intent);
                if (data.intent === "peek") {
                    return { success: true, data: makeIdleSnapshot() };
                }
                return { success: true, data: makeCompleteSnapshot() };
            }),
        );

        const user = userEvent.setup();
        renderApp(<Popup />);

        expect(
            await screen.findByRole("button", { name: "Estimate playlist" }),
        ).toBeInTheDocument();
        expect(screen.getByText("This may take a moment")).toBeInTheDocument();
        expect(intents).toEqual(["peek"]);

        await user.click(screen.getByRole("button", { name: "Estimate playlist" }));

        expect(await screen.findByText("Architecture Course")).toBeInTheDocument();
        expect(screen.getByText("1080p")).toBeInTheDocument();
        expect(screen.getByText("1/2 videos")).toBeInTheDocument();
        expect(screen.getByText("110 MB")).toBeInTheDocument(); // 100M + 10M (only video 1 audio)
        expect(screen.getByText("11 MB/min")).toBeInTheDocument(); // 110M / 10 min
        expect(screen.getByText("720p")).toBeInTheDocument();
        expect(screen.getByText("180 MB")).toBeInTheDocument(); // 150M + 30M
        expect(screen.getByText("6 MB/min")).toBeInTheDocument(); // 180M / 30 min
        expect(screen.queryByText("2/2 videos")).not.toBeInTheDocument();
        expect(screen.getByText(/1 unavailable skipped/)).toBeInTheDocument();
        expect(intents).toEqual(["peek", "start"]);

        // Toggle Include audio off (always available in playlist popup, even with advancedView=false)
        const audioSwitch = screen.getByRole("switch", {
            name: "Include audio in sizes",
        });
        await user.click(audioSwitch);
        await waitFor(() => {
            expect(screen.getByText("100 MB")).toBeInTheDocument();
            expect(screen.getByText("150 MB")).toBeInTheDocument();
        });
    });

    test("shows cached playlist results immediately on open without clicking Estimate playlist", async () => {
        stubActiveTab(PLAYLIST_URL);

        const intents: Array<string | undefined> = [];
        cleanups.push(
            onBackgroundMessage("estimatePlaylist", ({ data }) => {
                intents.push(data.intent);
                return { success: true, data: makeCompleteSnapshot() };
            }),
        );

        renderApp(<Popup />);

        expect(await screen.findByText("Architecture Course")).toBeInTheDocument();
        expect(screen.getByText("180 MB")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Estimate playlist" })).not.toBeInTheDocument();
        expect(intents).toEqual(["peek"]);
    });

    test("shows standard rate-limit error card with Retry when rate limited", async () => {
        stubActiveTab(PLAYLIST_URL);
        let attempts = 0;

        cleanups.push(
            onBackgroundMessage("estimatePlaylist", ({ data }) => {
                if (data.intent === "peek") {
                    return { success: true, data: makeIdleSnapshot() };
                }
                attempts++;
                if (attempts === 1) {
                    return {
                        success: false,
                        message: "HTTP 429",
                        errorCode: "rate_limited",
                    };
                }
                return { success: true, data: makeCompleteSnapshot() };
            }),
        );

        const user = userEvent.setup();
        renderApp(<Popup />);

        await user.click(await screen.findByRole("button", { name: "Estimate playlist" }));
        expect(await screen.findByText("Too many requests")).toBeInTheDocument();

        await user.click(screen.getByRole("button", { name: "Retry" }));
        expect(await screen.findByText("Architecture Course")).toBeInTheDocument();
        expect(attempts).toBe(2);
    });

    test("treats /watch?v=...&list=... strictly as a normal video with no playlist tabs or playlist RPCs", async () => {
        stubActiveTab(WATCH_IN_PLAYLIST_URL);
        let playlistCalls = 0;

        cleanups.push(
            onBackgroundMessage("estimateMedia", () => ({
                success: true,
                data: SAMPLE_VIDEO_ESTIMATE,
            })),
        );
        cleanups.push(
            onBackgroundMessage("estimatePlaylist", () => {
                playlistCalls++;
                return { success: true, data: makeCompleteSnapshot() };
            }),
        );

        renderApp(<Popup />);

        expect(await screen.findByText("Lecture 2: Seams")).toBeInTheDocument();
        expect(screen.getByText("50 MB")).toBeInTheDocument();
        expect(screen.queryByRole("tab", { name: "Playlist" })).not.toBeInTheDocument();
        expect(playlistCalls).toBe(0);
    });
});
