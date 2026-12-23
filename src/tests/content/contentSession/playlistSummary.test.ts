import { describe, expect, test } from "bun:test";

import type { PlaylistEstimate } from "@app-types/platforms.types";
import type { EstimatePlaylistMessage } from "@app-types/types";

import { onBackgroundMessage } from "@/messaging";

import { waitFor } from "../../waitFor";
import { setupContentSessionHarness } from "./helpers";

const ESTIMATE: PlaylistEstimate = JSON.parse(
    `{"playlistId":"PLcontent001","title":"In-Page Course","durationSeconds":1200,"hasAudio":true,"counts":{"discovered":100,"estimated":2,"skipped":0,"truncated":true},"formats":[{"resolution":1080,"videoCount":1,"videoSizeBytes":100000000,"audioSizeBytes":10000000,"durationSeconds":600},{"resolution":720,"videoCount":2,"videoSizeBytes":120000000,"audioSizeBytes":20000000,"durationSeconds":1200}]}`,
) as PlaylistEstimate;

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

        const host = document.querySelector("#TubeSize-Playlist-Host")!;
        expect(host.previousElementSibling).toBe(
            document.querySelector("yt-flexible-actions-view-model"),
        );
        const shadow = host.shadowRoot!;
        expect(shadow.textContent).toContain("Estimate playlist");

        [...shadow.querySelectorAll("button")]
            .find((b) => b.textContent?.includes("Estimate"))!
            .click();
        await waitFor(() => expect(shadow.textContent).toContain("110 MB"));
        expect(requests.map((r) => r.intent)).toEqual(["peek", "start"]);
        for (const text of [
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
        expect(document.querySelector("#TubeSize-Playlist-Host")).toBeNull();
    });

    test("waits for the playlist page when opened from a channel", async () => {
        const requests: EstimatePlaylistMessage[] = [];
        messageCleanups.push(
            onBackgroundMessage("estimatePlaylist", ({ data }) => {
                requests.push(data);
                return { success: true, data: null };
            }),
        );
        const header = `<yt-page-header-view-model><h1>Title</h1><yt-flexible-actions-view-model></yt-flexible-actions-view-model></yt-page-header-view-model>`;
        document.body.innerHTML = `<ytd-browse page-subtype="channels">${header}</ytd-browse><ytd-browse page-subtype="playlist" hidden>${header}</ytd-browse>`;
        const channel = document.querySelector("[page-subtype='channels']")!;
        const playlist = document.querySelector("[page-subtype='playlist']")!;

        await getSession().navigate("https://www.youtube.com/playlist?list=PLcontent001");
        await waitFor(() => expect(requests).toHaveLength(1));
        expect(document.querySelector("#TubeSize-Playlist-Host")).toBeNull();

        channel.setAttribute("hidden", "");
        playlist.removeAttribute("hidden");
        await waitFor(() =>
            expect(playlist.querySelector("#TubeSize-Playlist-Host")).not.toBeNull(),
        );
    });
});
