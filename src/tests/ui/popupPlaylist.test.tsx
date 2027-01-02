import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import type { PlaylistEstimate, VodMediaEstimate } from "@app-types/platforms.types";
import type { PlaylistProgress } from "@app-types/types";
import Popup from "@pages/popup/popup";
import { saveSettings } from "@shared/extension/settings";
import userEvent from "@testing-library/user-event";

import { clearDatabaseData } from "@/db";
import { setLanguage } from "@/i18n/language";
import { onBackgroundMessage, onTabMessage } from "@/messaging";
import { getPopupPrefs, savePopupPrefs } from "@/ui/popupPrefs";

import { speedUpTimers } from "../fastTimers";
import { renderApp, screen, waitFor } from "../render";
import { deliverTabMessages } from "../tabMessages";

const PLAYLIST_URL = "https://www.youtube.com/playlist?list=PLcourse00001";
const WATCH_URL = "https://www.youtube.com/watch?v=I82j7AzMU80&list=PLcourse00001&index=2";
const SAMPLE_VIDEO: VodMediaEstimate = {
    platform: "youtube",
    contentType: "vod",
    title: "Lecture 2: Seams",
    durationSeconds: 600,
    formats: [
        {
            kind: "vod",
            formatId: 399,
            resolution: 1080,
            sizeBytes: 50e6,
            sizePerSecondBytes: 83_333,
        },
    ],
};
const SAMPLE_ESTIMATE: PlaylistEstimate = JSON.parse(
    `{"playlistId":"PLcourse00001","title":"Architecture Course","durationSeconds":1800,"hasAudio":true,"counts":{"discovered":3,"estimated":2,"skipped":1,"truncated":false},"formats":[{"resolution":1080,"videoCount":1,"videoSizeBytes":100000000,"audioSizeBytes":10000000,"durationSeconds":600},{"resolution":720,"videoCount":2,"videoSizeBytes":150000000,"audioSizeBytes":30000000,"durationSeconds":1800}]}`,
) as PlaylistEstimate;

const expectSizes = (...rows: string[]) => {
    const panel = screen.getByRole("region", { name: "Playlist size" });
    for (const row of rows) expect(panel).toHaveTextContent(row);
};

const resetPopupState = async () => {
    await setLanguage("en");
    await saveSettings({ advancedView: false });
    await savePopupPrefs({ includeAudio: true });
    await clearDatabaseData();
};

describe("popup playlist estimation UI", () => {
    const cleanups: Array<() => void> = [];
    const stubTab = (url: string) => {
        const spy = spyOn(globalThis.chrome.tabs, "query").mockImplementation((async () => [
            { id: 1, url, active: true },
        ]) as unknown as typeof chrome.tabs.query);
        cleanups.push(() => spy.mockRestore());
    };

    beforeEach(resetPopupState);
    afterEach(async () => {
        while (cleanups.length > 0) cleanups.pop()?.();
        await resetPopupState();
    });

    test("starts idle, says it is estimating, then displays exact per-tier totals and N/M labels", async () => {
        speedUpTimers();
        stubTab(PLAYLIST_URL);
        const intents: Array<string | undefined> = [];
        const notifiedPlaylists: string[] = [];
        const startResponse = Promise.withResolvers<void>();
        let progress: PlaylistProgress | null = null;
        cleanups.push(
            deliverTabMessages(),
            onBackgroundMessage("getPlaylistProgress", () => ({ success: true, data: progress })),
            onTabMessage("playlistEstimateStarted", ({ data }) => {
                notifiedPlaylists.push(data.playlistId);
            }),
            onBackgroundMessage("estimatePlaylist", async ({ data }) => {
                intents.push(data.intent);
                if (data.intent === "peek") return { success: true, data: null };
                await startResponse.promise;
                return { success: true, data: SAMPLE_ESTIMATE };
            }),
        );

        const user = userEvent.setup();
        renderApp(<Popup />);
        const estimateButton = await screen.findByRole("button", {
            name: "Estimate playlist size",
        });
        expect(notifiedPlaylists).toEqual([]);
        await user.click(estimateButton);
        expect(await screen.findByText("Finding videos…")).toBeInTheDocument();
        expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");

        progress = { completed: 1, total: 3 };
        expect(await screen.findByText("1 / 3")).toBeInTheDocument();
        expect(screen.getByText("Adding up every video…")).toBeInTheDocument();
        expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "1");
        expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuemax", "3");
        await waitFor(() => expect(notifiedPlaylists).toEqual(["PLcourse00001"]));
        startResponse.resolve();
        expect(await screen.findByText("Architecture Course")).toBeInTheDocument();
        expect(screen.getByText("2 videos")).toBeInTheDocument();
        expectSizes("1080p1/2 videos110MB", "720p180MB");
        expect(screen.queryByText(/\/min/)).not.toBeInTheDocument();
        expect(screen.queryByText("2/2 videos")).not.toBeInTheDocument();
        expect(screen.getByText(/1 unavailable skipped/)).toBeInTheDocument();
        expect(intents).toEqual(["peek", "start"]);
    });

    test("offers the audio switch only in Advanced view and always includes audio otherwise", async () => {
        stubTab(PLAYLIST_URL);
        cleanups.push(
            onBackgroundMessage("estimatePlaylist", () => ({
                success: true,
                data: SAMPLE_ESTIMATE,
            })),
        );

        await saveSettings({ advancedView: true });
        const { user, unmount } = renderApp(<Popup />);
        await user.click(await screen.findByRole("switch", { name: "Include audio in sizes" }));
        await waitFor(() => expectSizes("1080p1/2 videos100MB", "720p150MB"));
        expect((await getPopupPrefs()).includeAudio).toBe(false);
        unmount();

        await saveSettings({ advancedView: false });
        renderApp(<Popup />);
        await waitFor(() => expectSizes("1080p1/2 videos110MB", "720p180MB"));
        expect(
            screen.queryByRole("switch", { name: "Include audio in sizes" }),
        ).not.toBeInTheDocument();
    });

    test("keeps the error card with a Retrying button while a retry is in flight", async () => {
        stubTab(PLAYLIST_URL);
        const retryResponse = Promise.withResolvers<void>();
        let startCalls = 0;
        cleanups.push(
            onBackgroundMessage("estimatePlaylist", async ({ data }) => {
                if (data.intent === "peek") return { success: true, data: null };
                startCalls++;
                if (startCalls === 1) {
                    return { success: false, message: "HTTP 429", errorCode: "rate_limited" };
                }
                await retryResponse.promise;
                return { success: true, data: SAMPLE_ESTIMATE };
            }),
        );

        const { user } = renderApp(<Popup />);
        await user.click(await screen.findByRole("button", { name: "Estimate playlist size" }));
        await user.click(await screen.findByRole("button", { name: "Retry" }));
        await waitFor(() => expect(startCalls).toBe(2));

        expect(screen.getByText("Too many requests")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: /Retrying/ })).toBeDisabled();

        retryResponse.resolve();
        expect(await screen.findByText("Architecture Course")).toBeInTheDocument();
        expect(screen.queryByText("Too many requests")).not.toBeInTheDocument();
    });

    test("shows cached results immediately, retries on 429, and keeps /watch?list= as a normal video", async () => {
        stubTab(PLAYLIST_URL);
        let mode: "warm" | "429" | "ok" = "warm";
        let playlistCalls = 0;
        cleanups.push(
            onBackgroundMessage("estimateMedia", () => ({ success: true, data: SAMPLE_VIDEO })),
            onBackgroundMessage("estimatePlaylist", ({ data }) => {
                playlistCalls++;
                if (mode === "warm") return { success: true, data: SAMPLE_ESTIMATE };
                if (data.intent === "peek") return { success: true, data: null };
                if (mode === "429") {
                    mode = "ok";
                    return { success: false, message: "HTTP 429", errorCode: "rate_limited" };
                }
                return { success: true, data: SAMPLE_ESTIMATE };
            }),
        );

        const { unmount } = renderApp(<Popup />);
        expect(await screen.findByText("Architecture Course")).toBeInTheDocument();
        expect(
            screen.queryByRole("button", { name: "Estimate playlist size" }),
        ).not.toBeInTheDocument();
        unmount();

        mode = "429";
        const user = userEvent.setup();
        const view = renderApp(<Popup />);
        await user.click(await screen.findByRole("button", { name: "Estimate playlist size" }));
        expect(await screen.findByText("Too many requests")).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "Retry" }));
        expect(await screen.findByText("Architecture Course")).toBeInTheDocument();
        view.unmount();

        playlistCalls = 0;
        stubTab(WATCH_URL);
        renderApp(<Popup />);
        expect(await screen.findByText("Lecture 2: Seams")).toBeInTheDocument();
        expect(screen.getByText("50 MB")).toBeInTheDocument();
        expect(playlistCalls).toBe(0);
    });
});
