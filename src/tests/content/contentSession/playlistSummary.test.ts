import { describe, expect, test } from "bun:test";

import type { PlaylistEstimate } from "@app-types/platforms.types";
import type { EstimatePlaylistMessage, PlaylistProgress } from "@app-types/types";

import { onBackgroundMessage, sendTabMessage } from "@/messaging";

import { speedUpTimers } from "../../fastTimers";
import { deliverTabMessages } from "../../tabMessages";
import { waitFor } from "../../waitFor";
import { setupContentSessionHarness } from "./helpers";

const ESTIMATE: PlaylistEstimate = JSON.parse(
    `{"playlistId":"PLcontent001","title":"In-Page Course","durationSeconds":1200,"hasAudio":true,"counts":{"discovered":100,"estimated":2,"skipped":0,"truncated":true},"formats":[{"resolution":1080,"videoCount":1,"videoSizeBytes":100000000,"audioSizeBytes":10000000,"durationSeconds":600},{"resolution":720,"videoCount":2,"videoSizeBytes":120000000,"audioSizeBytes":20000000,"durationSeconds":1200}]}`,
) as PlaylistEstimate;

const getHost = () => document.querySelector("#TubeSize-Playlist-Host");
const cardText = () => getHost()?.shadowRoot?.textContent;

describe("contentSession YouTube playlist summary", () => {
    const { messageCleanups, getSession } = setupContentSessionHarness();

    test("mounts inline in sidebar, renders audio-inclusive tiers without MB/min, shows 100-video cap note, and unmounts on nav", async () => {
        const requests: EstimatePlaylistMessage[] = [];
        messageCleanups.push(
            onBackgroundMessage("estimatePlaylist", ({ data }) => {
                requests.push(data);
                return { success: true, data: data.intent === "peek" ? null : ESTIMATE };
            }),
        );

        document.body.innerHTML = `<ytd-browse page-subtype="playlist"><yt-page-header-view-model><h1 style="color:rgb(255,255,255)">Course</h1><yt-flexible-actions-view-model><button>Play all</button></yt-flexible-actions-view-model></yt-page-header-view-model></ytd-browse>`;

        await getSession().navigate("https://www.youtube.com/playlist?list=PLcontent001");
        await waitFor(() => expect(requests).toHaveLength(1));

        const host = getHost()!;
        expect(host.previousElementSibling).toBe(
            document.querySelector("yt-flexible-actions-view-model"),
        );
        const shadow = host.shadowRoot!;
        expect(shadow.textContent).toContain("Estimate playlist size");

        [...shadow.querySelectorAll("button")]
            .find((b) => b.textContent?.includes("Estimate"))!
            .click();
        await waitFor(() => expect(shadow.textContent).toContain("110 MB"));
        expect(requests.map((r) => r.intent)).toEqual(["peek", "start"]);
        for (const text of [
            "Playlist size · 2 videos",
            "1080p",
            "1/2 videos",
            "720p",
            "140 MB",
            "Counting only the first 100 videos",
        ]) {
            expect(shadow.textContent).toContain(text);
        }
        expect(shadow.textContent).not.toContain("/min");

        await getSession().navigate("https://www.youtube.com/");
        expect(getHost()).toBeNull();
    });

    test("follows an estimate started from the popup, ignoring other playlists", async () => {
        speedUpTimers();
        const intents: Array<string | undefined> = [];
        const startResponse = Promise.withResolvers<void>();
        let progress: PlaylistProgress | null = null;
        messageCleanups.push(
            deliverTabMessages(),
            onBackgroundMessage("getPlaylistProgress", () => ({ success: true, data: progress })),
            onBackgroundMessage("estimatePlaylist", async ({ data }) => {
                intents.push(data.intent);
                if (data.intent === "peek") return { success: true, data: null };
                await startResponse.promise;
                return { success: true, data: ESTIMATE };
            }),
        );
        document.body.innerHTML = `<ytd-browse page-subtype="playlist"><yt-page-header-view-model><h1>Course</h1><yt-flexible-actions-view-model></yt-flexible-actions-view-model></yt-page-header-view-model></ytd-browse>`;
        await getSession().navigate("https://www.youtube.com/playlist?list=PLcontent001");
        await waitFor(() => expect(intents).toEqual(["peek"]));

        const tab = { tabId: 1, frameId: 0 };
        await sendTabMessage("playlistEstimateStarted", { playlistId: "PLother0001" }, tab);
        expect(cardText()).toContain("Estimate playlist size");

        await sendTabMessage("playlistEstimateStarted", { playlistId: "PLcontent001" }, tab);
        expect(cardText()).toContain("Finding videos…");
        expect(cardText()).not.toContain("Estimate playlist size");

        progress = { completed: 1, total: 2 };
        await waitFor(() => expect(cardText()).toContain("Adding up every video…1 / 2"));

        startResponse.resolve();
        await waitFor(() => expect(cardText()).toContain("110 MB"));
        expect(intents).toEqual(["peek", "start"]);
    });

    test("shows progress of a run already going when the page opens, then its error", async () => {
        speedUpTimers();
        const peekResponse = Promise.withResolvers<void>();
        messageCleanups.push(
            onBackgroundMessage("getPlaylistProgress", () => ({
                success: true,
                data: { completed: 5, total: 9 },
            })),
            onBackgroundMessage("estimatePlaylist", async () => {
                await peekResponse.promise;
                return { success: false, message: "HTTP 429", errorCode: "rate_limited" };
            }),
        );
        document.body.innerHTML = `<ytd-browse page-subtype="playlist"><yt-page-header-view-model><h1>Course</h1><yt-flexible-actions-view-model></yt-flexible-actions-view-model></yt-page-header-view-model></ytd-browse>`;
        await getSession().navigate("https://www.youtube.com/playlist?list=PLcontent001");
        await waitFor(() => expect(cardText()).toContain("5 / 9"));

        peekResponse.resolve();
        await waitFor(() => expect(cardText()).toContain("Too many requests"));
    });

    test("waits for the playlist page when a channel page is still showing after the URL changes", async () => {
        let peeks = 0;
        messageCleanups.push(
            onBackgroundMessage("estimatePlaylist", () => {
                peeks += 1;
                return { success: true, data: null };
            }),
        );
        const header = `<yt-page-header-view-model><h1>Title</h1><yt-flexible-actions-view-model></yt-flexible-actions-view-model></yt-page-header-view-model>`;
        document.body.innerHTML = `<ytd-browse id="channel" page-subtype="channels">${header}</ytd-browse><ytd-browse id="playlist">${header}</ytd-browse>`;

        await getSession().navigate("https://www.youtube.com/playlist?list=PLcontent001");
        await waitFor(() => expect(peeks).toBe(1));
        expect(getHost()).toBeNull();

        document.querySelector("#channel")!.toggleAttribute("hidden", true);
        document.querySelector("#playlist")!.setAttribute("page-subtype", "playlist");

        await waitFor(() => expect(getHost()?.closest("ytd-browse")?.id).toBe("playlist"));
    });
});
