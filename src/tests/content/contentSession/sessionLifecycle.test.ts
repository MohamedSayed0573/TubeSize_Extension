import { describe, expect, test } from "bun:test";

import type { EstimateMediaMessage } from "@app-types/types";
import { saveSettings } from "@shared/extension/settings";
import { fireEvent } from "@testing-library/dom";

import { onBackgroundMessage } from "@/messaging";

import { waitFor } from "../../waitFor";
import {
    createKickQualityMenu,
    createTwitchQualityMenu,
    createVideo,
    createYoutubeQualityMenu,
    getToastContainer,
    getToastHost,
    HIGH_BITRATE_VOD,
    SAMPLE_KICK_LIVE,
    SAMPLE_TWITCH_LIVE,
    SECOND_YOUTUBE_VOD,
    setupContentSessionHarness,
} from "./helpers";

const { getSession, messageCleanups } = setupContentSessionHarness();

describe("createContentSession", () => {
    test("scrapes ytInitialPlayerResponse only on initial load, injects quality menu badges, and mounts toast", async () => {
        const requests: EstimateMediaMessage[] = [];
        messageCleanups.push(
            onBackgroundMessage("estimateMedia", ({ data }) => {
                requests.push(data);
                return {
                    success: true,
                    data: requests.length === 1 ? HIGH_BITRATE_VOD : SECOND_YOUTUBE_VOD,
                };
            }),
        );

        const script = document.createElement("script");
        script.textContent = "var ytInitialPlayerResponse = { videoDetails: { videoId: '1' } };";
        document.body.append(script);
        createYoutubeQualityMenu(["2160p", "1080p"]);
        document.body.append(createVideo(2160));

        await getSession().navigate();
        await waitFor(() => {
            expect(getToastHost()).toBeInTheDocument();
        });

        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({
            kind: "platform",
            url: "https://www.youtube.com/watch?v=I82j7AzMU80",
            html: expect.stringContaining("ytInitialPlayerResponse"),
        });
        expect(
            [...document.querySelectorAll(".tubesize-quality-menu-panel")].map(
                (el) => el.textContent,
            ),
        ).toEqual(["900 MB", "180 MB"]);
        expect(getToastContainer()).toHaveTextContent("900 MB");

        await getSession().navigate("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
        await waitFor(() => {
            expect(getToastContainer()).toHaveTextContent("720 MB");
        });

        expect(requests).toHaveLength(2);
        expect(requests[1]).toMatchObject({
            kind: "platform",
            url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            html: undefined,
        });
        expect(
            [...document.querySelectorAll(".tubesize-quality-menu-panel")].map(
                (el) => el.textContent,
            ),
        ).toEqual(["720 MB"]);
    });

    test("ignores earlier scripts that only reference ytInitialPlayerResponse and scrapes the player assignment script", async () => {
        await saveSettings({ toasterEnabled: false });
        const requests: EstimateMediaMessage[] = [];
        messageCleanups.push(
            onBackgroundMessage("estimateMedia", ({ data }) => {
                requests.push(data);
                return { success: true, data: HIGH_BITRATE_VOD };
            }),
        );

        const referenceScript = document.createElement("script");
        referenceScript.textContent = "if (window.ytInitialPlayerResponse) { boot(); }";
        const nullAssignScript = document.createElement("script");
        nullAssignScript.textContent = "window.ytInitialPlayerResponse = null;";
        const playerScript = document.createElement("script");
        playerScript.textContent =
            'var ytInitialPlayerResponse = {"videoDetails":{"videoId":"I82j7AzMU80"}};';
        document.body.append(referenceScript, nullAssignScript, playerScript, createVideo(1080));

        await getSession().navigate();

        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({
            kind: "platform",
            html: playerScript.textContent,
        });
    });

    test("skips toaster when toasterEnabled is false while still injecting YouTube quality menu", async () => {
        await saveSettings({ toasterEnabled: false });
        messageCleanups.push(
            onBackgroundMessage("estimateMedia", () => ({
                success: true,
                data: HIGH_BITRATE_VOD,
            })),
        );

        createYoutubeQualityMenu(["2160p"]);
        document.body.append(createVideo(2160));

        await getSession().navigate();
        await waitFor(() => {
            expect(document.querySelectorAll(".tubesize-quality-menu-panel")).toHaveLength(1);
        });

        expect(document.querySelector(".tubesize-quality-menu-panel")).toHaveTextContent("900 MB");
        expect(getToastHost()).not.toBeInTheDocument();
    });

    test("applies a threshold changed mid-session on the next resolution change", async () => {
        messageCleanups.push(
            onBackgroundMessage("estimateMedia", () => ({ success: true, data: HIGH_BITRATE_VOD })),
        );
        const video = createVideo(1080);
        document.body.append(video);

        await getSession().navigate();
        expect(getToastHost()).not.toBeInTheDocument();

        await saveSettings({ toasterThreshold: 2000 });
        setVideoHeight(video, 2160);
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(getToastHost()).not.toBeInTheDocument();

        await saveSettings({ toasterThreshold: 600 });
        setVideoHeight(video, 1080);
        setVideoHeight(video, 2160);
        await waitFor(() => {
            expect(getToastContainer()).toHaveTextContent("crosses your 600 MB/hour threshold");
        });
    });

    test("shows alerts enabled mid-session on the next resolution change without a reload", async () => {
        await saveSettings({ toasterEnabled: false });
        messageCleanups.push(
            onBackgroundMessage("estimateMedia", () => ({ success: true, data: HIGH_BITRATE_VOD })),
        );
        const video = createVideo(1080);
        document.body.append(video);

        await getSession().navigate();
        expect(getToastHost()).not.toBeInTheDocument();

        await saveSettings({ toasterEnabled: true });
        setVideoHeight(video, 2160);
        await waitFor(() => {
            expect(getToastContainer()).toHaveTextContent("Current Quality: 2160p");
        });
    });

    test("clears toast, quality menu badges, and resize tracking when navigating to a non-video page", async () => {
        let requestCount = 0;
        messageCleanups.push(
            onBackgroundMessage("estimateMedia", () => {
                requestCount++;
                return { success: true, data: HIGH_BITRATE_VOD };
            }),
        );

        createYoutubeQualityMenu(["2160p"]);
        const video = createVideo(1080);
        document.body.append(video);

        await getSession().navigate();
        await waitFor(() => {
            expect(document.querySelectorAll(".tubesize-quality-menu-panel")).toHaveLength(1);
        });
        expect(getToastHost()).not.toBeInTheDocument();

        await getSession().navigate("https://www.youtube.com/");

        expect(requestCount).toBe(1);
        expect(document.querySelectorAll(".tubesize-quality-menu-panel")).toHaveLength(0);

        Object.defineProperty(video, "videoHeight", { value: 2160, configurable: true });
        fireEvent.resize(video);
        await Promise.resolve();
        expect(getToastHost()).not.toBeInTheDocument();
    });

    test("passes isFromPopup=false for Twitch and Kick live pages and injects live quality menu badges alongside live toasts", async () => {
        const requests: EstimateMediaMessage[] = [];
        messageCleanups.push(
            onBackgroundMessage("estimateMedia", ({ data }) => {
                requests.push(data);
                return {
                    success: true,
                    data:
                        data.kind === "platform" && data.url.includes("twitch.tv")
                            ? SAMPLE_TWITCH_LIVE
                            : SAMPLE_KICK_LIVE,
                };
            }),
        );

        document.body.append(createVideo(1080));
        const twitchMenu = createTwitchQualityMenu(["Auto", "1080p60<span>(Source)</span>"]);

        await getSession().navigate("https://www.twitch.tv/shroud");
        await waitFor(() => {
            expect(getToastHost()).toBeInTheDocument();
        });

        expect(requests[0]).toMatchObject({
            url: "https://www.twitch.tv/shroud",
            isFromPopup: false,
        });
        expect(getToastContainer()).toHaveTextContent("Per Hour Usage: 1.8 GB");
        expect(getToastContainer()).not.toHaveTextContent("Total Usage:");
        expect(
            [...twitchMenu.querySelectorAll(".tubesize-quality-menu-panel")].map(
                (el) => el.textContent,
            ),
        ).toEqual(["1.8 GB/hour"]);

        const kickMenu = createKickQualityMenu(["1080p60", "Auto"]);

        await getSession().navigate("https://kick.com/xqc");
        await waitFor(() => {
            expect(getToastHost()).toBeInTheDocument();
        });

        expect(requests[1]).toMatchObject({
            url: "https://kick.com/xqc",
            isFromPopup: false,
        });
        expect(getToastContainer()).toHaveTextContent("Per Hour Usage: 1.8 GB");
        expect(
            [...kickMenu.querySelectorAll(".tubesize-quality-menu-panel")].map(
                (el) => el.textContent,
            ),
        ).toEqual(["1.8 GB/hour"]);
        expect(twitchMenu.querySelector(".tubesize-quality-menu-panel")).not.toBeInTheDocument();

        await getSession().navigate("https://kick.com/browse");
        expect(document.querySelectorAll(".tubesize-quality-menu-panel")).toHaveLength(0);
    });

    test("handles SPA transitions across non-media and media routes on Twitch and Kick", async () => {
        const requests: EstimateMediaMessage[] = [];
        messageCleanups.push(
            onBackgroundMessage("estimateMedia", ({ data }) => {
                requests.push(data);
                return {
                    success: true,
                    data:
                        data.kind === "platform" && data.url.includes("twitch.tv")
                            ? SAMPLE_TWITCH_LIVE
                            : SAMPLE_KICK_LIVE,
                };
            }),
        );

        document.body.append(createVideo(1080));

        await getSession().navigate("https://www.twitch.tv/directory");
        expect(requests).toHaveLength(0);
        expect(getToastHost()).not.toBeInTheDocument();

        await getSession().navigate("https://www.twitch.tv/shroud");
        await waitFor(() => {
            expect(getToastHost()).toBeInTheDocument();
        });
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({
            url: "https://www.twitch.tv/shroud",
            isFromPopup: false,
        });

        await getSession().navigate("https://www.twitch.tv/directory");
        expect(getToastHost()).not.toBeInTheDocument();

        await getSession().navigate("https://kick.com/browse");
        expect(requests).toHaveLength(1);

        await getSession().navigate("https://kick.com/xqc");
        await waitFor(() => {
            expect(getToastHost()).toBeInTheDocument();
        });
        expect(requests).toHaveLength(2);
        expect(requests[1]).toMatchObject({
            url: "https://kick.com/xqc",
            isFromPopup: false,
        });
    });
});

function setVideoHeight(video: HTMLVideoElement, height: number) {
    Object.defineProperty(video, "videoHeight", { value: height, configurable: true });
    fireEvent.resize(video);
}
