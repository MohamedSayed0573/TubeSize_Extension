import { afterEach, describe, expect, test } from "bun:test";

import {
    PLAYLIST_SUMMARY_HOST_ID,
    type PlaylistSummaryViewState,
    renderPlaylistSummary,
    unmountPlaylistSummary,
} from "@/entrypoints/content/playlistSummary/playlistSummaryView";
import { findPlaylistAnchor } from "@/entrypoints/content/playlistSummary/youtubePlaylistAnchor";

afterEach(() => {
    unmountPlaylistSummary();
    document.body.innerHTML = "";
});

describe("youtubePlaylistAnchor", () => {
    test("prefers non-hidden browse anchor and skips .small-screen-form fallback", () => {
        document.body.innerHTML = `
            <ytd-browse page-subtype="playlist" hidden>
                <yt-page-header-view-model>
                    <yt-flexible-actions-view-model id="hidden-anchor"></yt-flexible-actions-view-model>
                </yt-page-header-view-model>
            </ytd-browse>
            <ytd-browse page-subtype="playlist">
                <yt-page-header-view-model>
                    <yt-flexible-actions-view-model class="small-screen-form" id="small-anchor"></yt-flexible-actions-view-model>
                    <yt-flexible-actions-view-model id="main-anchor"></yt-flexible-actions-view-model>
                </yt-page-header-view-model>
            </ytd-browse>
        `;

        expect(findPlaylistAnchor()?.id).toBe("main-anchor");
    });

    test.each([
        ["no playlist page exists yet", ""],
        [
            "an earlier playlist page is still hidden",
            `<ytd-browse page-subtype="playlist" hidden>
                <yt-page-header-view-model>
                    <yt-flexible-actions-view-model></yt-flexible-actions-view-model>
                </yt-page-header-view-model>
            </ytd-browse>`,
        ],
    ])("ignores the outgoing channel header while %s", (_state, playlistPage) => {
        document.body.innerHTML = `
            <ytd-browse page-subtype="channels">
                <yt-page-header-view-model>
                    <yt-flexible-actions-view-model></yt-flexible-actions-view-model>
                </yt-page-header-view-model>
            </ytd-browse>
            ${playlistPage}
        `;

        expect(findPlaylistAnchor()).toBeNull();
    });
});

describe("renderPlaylistSummary", () => {
    test("renders idle, loading, and error states with retry callback", () => {
        document.body.innerHTML = `<div id="anchor"></div>`;
        const anchor = document.querySelector("#anchor")!;
        let clicks = 0;

        renderPlaylistSummary({ phase: "idle" }, { anchor, onStart: () => (clicks += 1) });
        let shadow = document.querySelector(`#${PLAYLIST_SUMMARY_HOST_ID}`)!.shadowRoot!;
        expect(shadow.textContent).toContain("Estimate playlist size");
        shadow.querySelector("button")!.click();
        expect(clicks).toBe(1);

        renderPlaylistSummary({ phase: "loading" }, { anchor, onStart: () => (clicks += 1) });
        shadow = document.querySelector(`#${PLAYLIST_SUMMARY_HOST_ID}`)!.shadowRoot!;
        expect(shadow.textContent).toContain("Finding videos…");
        const bar = shadow.querySelector('[role="progressbar"]')!;
        expect(bar.hasAttribute("aria-valuenow")).toBe(false);

        renderPlaylistSummary(
            { phase: "loading", progress: { completed: 3, total: 12 } },
            { anchor, onStart: () => {} },
        );
        expect(shadow.textContent).toContain("Adding up every video…3 / 12");
        // The same element stays mounted, so its width animates.
        expect(shadow.querySelector('[role="progressbar"]')).toBe(bar);
        expect(bar.getAttribute("aria-valuenow")).toBe("3");
        expect(bar.getAttribute("aria-valuemax")).toBe("12");
        expect(bar.querySelector<HTMLElement>(".fill")!.style.width).toBe("25%");

        renderPlaylistSummary(
            { phase: "error", errorCode: "network_error" },
            { anchor, onStart: () => (clicks += 1) },
        );
        shadow = document.querySelector(`#${PLAYLIST_SUMMARY_HOST_ID}`)!.shadowRoot!;
        expect(shadow.querySelector('[role="alert"]')).not.toBeNull();
        shadow.querySelector("button")!.click();
        expect(clicks).toBe(2);
    });

    test.each<PlaylistSummaryViewState>([
        { phase: "idle" },
        { phase: "loading" },
        { phase: "error", errorCode: "network_error" },
        {
            phase: "ready",
            estimate: {
                playlistId: "PLbrand",
                title: "Course",
                durationSeconds: 600,
                hasAudio: true,
                counts: { discovered: 1, estimated: 1, skipped: 0, truncated: false },
                formats: [
                    {
                        resolution: 720,
                        videoCount: 1,
                        videoSizeBytes: 100_000_000,
                        audioSizeBytes: 10_000_000,
                        durationSeconds: 600,
                    },
                ],
            },
        },
    ])("names TubeSize in the $phase state", (state) => {
        document.body.innerHTML = `<div id="anchor"></div>`;
        renderPlaylistSummary(state, {
            anchor: document.querySelector("#anchor")!,
            onStart: () => {},
        });

        const shadow = document.querySelector(`#${PLAYLIST_SUMMARY_HOST_ID}`)!.shadowRoot!;
        expect(shadow.querySelector(".header")?.textContent).toContain("TubeSize");
        expect(shadow.querySelector(".header img")).not.toBeNull();
    });
});
