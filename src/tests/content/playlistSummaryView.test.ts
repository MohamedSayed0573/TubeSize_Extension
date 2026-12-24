import { afterEach, describe, expect, test } from "bun:test";

import {
    PLAYLIST_SUMMARY_HOST_ID,
    renderPlaylistSummary,
    unmountPlaylistSummary,
} from "@/entrypoints/content/playlistSummary/playlistSummaryView";
import {
    detectPlaylistHeaderTheme,
    findPlaylistAnchor,
} from "@/entrypoints/content/playlistSummary/youtubePlaylistAnchor";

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

    test("detects light vs dark theme from header text luminance", () => {
        document.body.innerHTML = `
            <yt-page-header-view-model id="light-hdr">
                <h1 style="color: rgb(15, 15, 15)">Light Mode</h1>
                <yt-flexible-actions-view-model id="light-anchor"></yt-flexible-actions-view-model>
            </yt-page-header-view-model>
            <yt-page-header-view-model id="dark-hdr">
                <h1 style="color: rgb(241, 241, 241)">Dark Mode</h1>
                <yt-flexible-actions-view-model id="dark-anchor"></yt-flexible-actions-view-model>
            </yt-page-header-view-model>
        `;

        expect(detectPlaylistHeaderTheme(document.querySelector("#light-anchor")!)).toBe("light");
        expect(detectPlaylistHeaderTheme(document.querySelector("#dark-anchor")!)).toBe("dark");
    });
});

describe("renderPlaylistSummary", () => {
    test("renders idle, loading, and error states with retry callback", () => {
        document.body.innerHTML = `<div id="anchor"></div>`;
        const anchor = document.querySelector("#anchor")!;
        let clicks = 0;

        renderPlaylistSummary(
            { phase: "idle" },
            { anchor, theme: "dark", onStart: () => (clicks += 1) },
        );
        let shadow = document.querySelector(`#${PLAYLIST_SUMMARY_HOST_ID}`)!.shadowRoot!;
        expect(shadow.textContent).toContain("Estimate playlist");
        shadow.querySelector("button")!.click();
        expect(clicks).toBe(1);

        renderPlaylistSummary(
            { phase: "loading" },
            { anchor, theme: "light", onStart: () => (clicks += 1) },
        );
        shadow = document.querySelector(`#${PLAYLIST_SUMMARY_HOST_ID}`)!.shadowRoot!;
        expect(shadow.querySelector("section")?.getAttribute("data-theme")).toBe("light");
        expect(shadow.querySelector(".spinner")).not.toBeNull();

        renderPlaylistSummary(
            { phase: "error", errorCode: "network_error" },
            { anchor, theme: "dark", onStart: () => (clicks += 1) },
        );
        shadow = document.querySelector(`#${PLAYLIST_SUMMARY_HOST_ID}`)!.shadowRoot!;
        expect(shadow.querySelector('[role="alert"]')).not.toBeNull();
        shadow.querySelector("button")!.click();
        expect(clicks).toBe(2);
    });
});
