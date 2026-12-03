import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import type { PlaylistEstimateSnapshot, VodMediaEstimate } from "@app-types/platforms.types";
import { saveSettings } from "@lib/settings";
import Popup from "@pages/popup/popup";
import userEvent from "@testing-library/user-event";

import { clearDatabaseData } from "@/db";
import { setLanguage } from "@/i18n/language";
import { onBackgroundMessage } from "@/messaging";

import { renderApp, screen, waitFor } from "./render";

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

function makeSnapshot(overrides: Partial<PlaylistEstimateSnapshot> = {}): PlaylistEstimateSnapshot {
    const allEstimate: VodMediaEstimate = {
        platform: "youtube",
        contentType: "vod",
        title: "Architecture Course",
        durationSeconds: 3600,
        formats: [
            {
                kind: "vod",
                resolution: 1080,
                sizeBytes: 300_000_000,
                sizePerSecondBytes: 83_333,
            },
            {
                kind: "vod",
                resolution: 720,
                sizeBytes: 150_000_000,
                sizePerSecondBytes: 41_666,
            },
        ],
        audio: {
            formatId: 0,
            codec: "opus",
            sizeBytes: 30_000_000,
            bytesPerSecond: 8_333,
            itags: [],
        },
    };

    const remainingEstimate: VodMediaEstimate = {
        platform: "youtube",
        contentType: "vod",
        title: "Architecture Course",
        durationSeconds: 1800,
        formats: [
            {
                kind: "vod",
                resolution: 1080,
                sizeBytes: 120_000_000,
                sizePerSecondBytes: 66_666,
            },
        ],
        audio: {
            formatId: 0,
            codec: "opus",
            sizeBytes: 10_000_000,
            bytesPerSecond: 5_555,
            itags: [],
        },
    };

    return {
        playlistId: "PLcourse00001",
        status: "complete",
        title: "Architecture Course",
        counts: {
            discovered: 3,
            estimated: 2,
            watched: 1,
            skipped: 1,
            skipReasons: { members_only: 1 },
            truncated: false,
        },
        buckets: {
            all: {
                itemCount: 3,
                estimatedCount: 2,
                estimate: allEstimate,
                fallbackCounts: { 1080: 1 },
            },
            remaining: {
                itemCount: 1,
                estimatedCount: 1,
                estimate: remainingEstimate,
                fallbackCounts: {},
            },
        },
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
        await clearDatabaseData();
    });

    afterEach(async () => {
        while (cleanups.length > 0) cleanups.pop()?.();
        await setLanguage("en");
        await saveSettings({ advancedView: false });
        await clearDatabaseData();
    });

    test("renders standalone YouTube playlist with All/Remaining zero-RPC toggle, notes, and Advanced View audio control", async () => {
        stubActiveTab(PLAYLIST_URL);
        await saveSettings({ advancedView: true });

        let rpcCalls = 0;
        cleanups.push(
            onBackgroundMessage("estimatePlaylist", () => {
                rpcCalls++;
                return { success: true, data: makeSnapshot() };
            }),
        );

        const user = userEvent.setup();
        renderApp(<Popup />);

        expect(await screen.findByText("Architecture Course")).toBeInTheDocument();
        expect(screen.getByText("330 MB")).toBeInTheDocument(); // 300 MB video + 30 MB audio
        expect(screen.getByText(/1 unavailable skipped/)).toBeInTheDocument();
        expect(screen.getByText(/Mixed qualities/)).toBeInTheDocument();
        expect(rpcCalls).toBe(1);

        // Toggle Remaining without another RPC
        await user.click(screen.getByRole("button", { name: "Remaining (1)" }));
        expect(await screen.findByText("130 MB")).toBeInTheDocument(); // 120 MB video + 10 MB audio
        expect(rpcCalls).toBe(1);

        // Toggle Include audio off in Advanced View
        const audioSwitch = screen.getByRole("switch", { name: "Include audio in sizes" });
        await user.click(audioSwitch);
        await waitFor(() => {
            expect(screen.getByText("120 MB")).toBeInTheDocument();
        });
    });

    test("shows rate-limited banner with working Resume button and handles all-watched remaining state", async () => {
        stubActiveTab(PLAYLIST_URL);
        const intents: Array<string | undefined> = [];

        cleanups.push(
            onBackgroundMessage("estimatePlaylist", ({ data }) => {
                intents.push(data.intent);
                if (data.intent === "resume") {
                    return {
                        success: true,
                        data: makeSnapshot({
                            status: "complete",
                            buckets: {
                                all: makeSnapshot().buckets.all,
                                remaining: {
                                    itemCount: 0,
                                    estimatedCount: 0,
                                    fallbackCounts: {},
                                },
                            },
                        }),
                    };
                }
                return {
                    success: true,
                    data: makeSnapshot({ status: "paused_rate_limited" }),
                };
            }),
        );

        const user = userEvent.setup();
        renderApp(<Popup />);

        expect(await screen.findByRole("alert")).toHaveTextContent(
            "Paused due to rate limits. Showing partial total.",
        );
        await user.click(screen.getByRole("button", { name: "Resume" }));

        await waitFor(() => {
            expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        });
        expect(intents).toEqual([undefined, "resume"]);

        await user.click(screen.getByRole("button", { name: "Remaining (0)" }));
        expect(
            await screen.findByText("All playlist videos have been watched."),
        ).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "Show all" }));
        expect(await screen.findByText("330 MB")).toBeInTheDocument();
    });

    test("shows Video / Playlist tabs on watch-in-playlist URLs and fetches playlist lazily", async () => {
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
                return { success: true, data: makeSnapshot() };
            }),
        );

        const user = userEvent.setup();
        renderApp(<Popup />);

        expect(await screen.findByText("Lecture 2: Seams")).toBeInTheDocument();
        expect(screen.getByText("50 MB")).toBeInTheDocument();
        expect(playlistCalls).toBe(0);

        await user.click(screen.getByRole("tab", { name: "Playlist" }));
        expect(await screen.findByText("Architecture Course")).toBeInTheDocument();
        // index=2 defaults to Remaining scope
        expect(screen.getByText("130 MB")).toBeInTheDocument();
        expect(playlistCalls).toBe(1);

        await user.click(screen.getByRole("tab", { name: "Video" }));
        expect(await screen.findByText("Lecture 2: Seams")).toBeInTheDocument();
    });
});
