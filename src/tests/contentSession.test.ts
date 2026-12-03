import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";

import type {
    LiveMediaEstimate,
    MediaEstimate,
    PlaylistEstimateSnapshot,
    VodMediaEstimate,
} from "@app-types/platforms.types";
import type { EstimateMediaMessage, EstimatePlaylistMessage } from "@app-types/types";
import { saveMediaCache } from "@lib/mediaCache";
import { saveSettings } from "@lib/settings";
import { waitFor } from "@testing-library/dom";
import type { ContentScriptContext } from "wxt/utils/content-script-context";

import {
    type ContentSession,
    createContentSession,
    isSamePageNavigation,
} from "@/entrypoints/content/contentSession";
import { unmountHoverStrip } from "@/entrypoints/content/hoverPreview/hoverStrip";
import { HOVER_DELAY_MS } from "@/entrypoints/content/hoverPreview/thumbnailHover";
import contentScript from "@/entrypoints/content/index";
import { unmountPlaylistSummary } from "@/entrypoints/content/playlistSummary";
import { setLanguage } from "@/i18n/language";
import { onBackgroundMessage } from "@/messaging";

let session: ContentSession | undefined;
const messageCleanups: Array<() => void> = [];

function createVideo(height: number): HTMLVideoElement {
    const video = document.createElement("video");
    Object.defineProperty(video, "videoHeight", {
        value: height,
        configurable: true,
    });
    return video;
}

function createYoutubeQualityMenu(labels: string[]) {
    const settingsMenu = document.createElement("div");
    settingsMenu.className = "ytp-settings-menu";

    const qualityPanel = document.createElement("div");
    qualityPanel.className = "ytp-panel ytp-quality-menu";

    const panelMenu = document.createElement("div");
    panelMenu.className = "ytp-panel-menu";

    for (const label of labels) {
        const menuItem = document.createElement("div");
        menuItem.className = "ytp-menuitem";
        const itemLabel = document.createElement("div");
        itemLabel.className = "ytp-menuitem-label";
        const innerDiv = document.createElement("div");
        const span = document.createElement("span");
        span.textContent = label;
        innerDiv.append(span);
        itemLabel.append(innerDiv);
        menuItem.append(itemLabel);
        panelMenu.append(menuItem);
    }

    qualityPanel.append(panelMenu);
    settingsMenu.append(qualityPanel);
    document.body.append(settingsMenu);
    return settingsMenu;
}

function getToastText(): string | null {
    return (
        document.querySelector("#TubeSize-Toast-Host")?.shadowRoot?.querySelector(".container")
            ?.textContent ?? null
    );
}

const HIGH_BITRATE_VOD: VodMediaEstimate = {
    platform: "youtube",
    contentType: "vod",
    title: "High Bitrate VOD",
    durationSeconds: 3600,
    channelName: "Creator",
    formats: [
        {
            kind: "vod",
            formatId: 313,
            resolution: 2160,
            sizeBytes: 900_000_000,
            sizePerSecondBytes: 250_000,
        },
        {
            kind: "vod",
            formatId: 137,
            resolution: 1080,
            sizeBytes: 180_000_000,
            sizePerSecondBytes: 50_000,
        },
    ],
};

const SECOND_YOUTUBE_VOD: VodMediaEstimate = {
    platform: "youtube",
    contentType: "vod",
    title: "Second VOD",
    durationSeconds: 3600,
    channelName: "Creator 2",
    formats: [
        {
            kind: "vod",
            formatId: 313,
            resolution: 2160,
            sizeBytes: 720_000_000,
            sizePerSecondBytes: 200_000,
        },
    ],
};

const SAMPLE_TWITCH_LIVE: LiveMediaEstimate = {
    platform: "twitch",
    contentType: "live",
    channelName: "shroud",
    channelUrl: "https://www.twitch.tv/shroud",
    formats: [{ kind: "live", resolution: 1080, sizePerSecondBytes: 500_000 }],
};

const SAMPLE_KICK_LIVE: LiveMediaEstimate = {
    platform: "kick",
    contentType: "live",
    channelName: "xqc",
    channelUrl: "https://kick.com/xqc",
    formats: [{ kind: "live", resolution: 1080, sizePerSecondBytes: 500_000 }],
};

beforeEach(async () => {
    session = createContentSession();
    await setLanguage("en");
    await saveSettings({ toasterEnabled: true, toasterThreshold: 500 });
});

afterEach(() => {
    while (messageCleanups.length > 0) messageCleanups.pop()?.();
    session?.dispose();
    session = undefined;
    unmountHoverStrip();
    unmountPlaylistSummary();
});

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

        await session!.navigate();
        await waitFor(() => {
            expect(document.querySelector("#TubeSize-Toast-Host")).not.toBeNull();
        });

        expect(requests).toHaveLength(1);
        expect(requests[0]?.url).toBe("https://www.youtube.com/watch?v=I82j7AzMU80");
        expect(requests[0]?.html).toContain("ytInitialPlayerResponse");
        expect(
            [...document.querySelectorAll(".tubesize-quality-menu-panel")].map(
                (el) => el.textContent,
            ),
        ).toEqual(["900 MB", "180 MB"]);
        expect(getToastText()).toContain("900 MB");

        await session!.navigate("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
        await waitFor(() => {
            expect(getToastText()).toContain("720 MB");
        });

        expect(requests).toHaveLength(2);
        expect(requests[1]?.url).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
        expect(requests[1]?.html).toBeUndefined();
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
        document.body.append(referenceScript, nullAssignScript, playerScript);

        await session!.navigate();

        expect(requests).toHaveLength(1);
        expect(requests[0]?.html).toBe(playerScript.textContent);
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

        await session!.navigate();
        await waitFor(() => {
            expect(document.querySelectorAll(".tubesize-quality-menu-panel")).toHaveLength(1);
        });

        expect(document.querySelector(".tubesize-quality-menu-panel")?.textContent).toBe("900 MB");
        expect(document.querySelector("#TubeSize-Toast-Host")).toBeNull();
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

        await session!.navigate();
        await waitFor(() => {
            expect(document.querySelectorAll(".tubesize-quality-menu-panel")).toHaveLength(1);
        });
        expect(document.querySelector("#TubeSize-Toast-Host")).toBeNull();

        await session!.navigate("https://www.youtube.com/");

        expect(requestCount).toBe(1);
        expect(document.querySelectorAll(".tubesize-quality-menu-panel")).toHaveLength(0);

        Object.defineProperty(video, "videoHeight", { value: 2160, configurable: true });
        video.dispatchEvent(new Event("resize"));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(document.querySelector("#TubeSize-Toast-Host")).toBeNull();
    });

    test("cancels stale in-flight navigation when a newer navigation supersedes it", async () => {
        let resolveFirst: ((value: { success: true; data: MediaEstimate }) => void) | undefined;

        messageCleanups.push(
            onBackgroundMessage("estimateMedia", () => {
                return new Promise((resolve) => {
                    resolveFirst = resolve;
                });
            }),
        );

        createYoutubeQualityMenu(["2160p", "1080p"]);
        document.body.append(createVideo(2160));

        const firstNav = session!.navigate();
        await waitFor(() => {
            expect(resolveFirst).toBeDefined();
        });

        await session!.navigate("https://www.youtube.com/");

        resolveFirst?.({ success: true, data: HIGH_BITRATE_VOD });
        await firstNav;
        await new Promise((resolve) => setTimeout(resolve, 20));

        expect(document.querySelectorAll(".tubesize-quality-menu-panel")).toHaveLength(0);
        expect(document.querySelector("#TubeSize-Toast-Host")).toBeNull();
    });

    test("passes isFromPopup=false for Twitch and Kick live pages and shows live toasts without quality menu injection", async () => {
        const requests: EstimateMediaMessage[] = [];
        messageCleanups.push(
            onBackgroundMessage("estimateMedia", ({ data }) => {
                requests.push(data);
                return {
                    success: true,
                    data: data.url.includes("twitch.tv") ? SAMPLE_TWITCH_LIVE : SAMPLE_KICK_LIVE,
                };
            }),
        );

        document.body.append(createVideo(1080));

        await session!.navigate("https://www.twitch.tv/shroud");
        await waitFor(() => {
            expect(document.querySelector("#TubeSize-Toast-Host")).not.toBeNull();
        });

        expect(requests[0]).toMatchObject({
            url: "https://www.twitch.tv/shroud",
            isFromPopup: false,
        });
        expect(getToastText()).toContain("1.8 GB/hour");
        expect(getToastText()).not.toContain("Total Usage:");
        expect(document.querySelectorAll(".tubesize-quality-menu-panel")).toHaveLength(0);

        await session!.navigate("https://kick.com/xqc");
        await waitFor(() => {
            expect(document.querySelector("#TubeSize-Toast-Host")).not.toBeNull();
        });

        expect(requests[1]).toMatchObject({
            url: "https://kick.com/xqc",
            isFromPopup: false,
        });
        expect(getToastText()).toContain("1.8 GB/hour");
        expect(document.querySelectorAll(".tubesize-quality-menu-panel")).toHaveLength(0);
    });

    test("handles SPA transitions across non-media and media routes on Twitch and Kick", async () => {
        const requests: EstimateMediaMessage[] = [];
        messageCleanups.push(
            onBackgroundMessage("estimateMedia", ({ data }) => {
                requests.push(data);
                return {
                    success: true,
                    data: data.url.includes("twitch.tv") ? SAMPLE_TWITCH_LIVE : SAMPLE_KICK_LIVE,
                };
            }),
        );

        document.body.append(createVideo(1080));

        await session!.navigate("https://www.twitch.tv/directory");
        expect(requests).toHaveLength(0);
        expect(document.querySelector("#TubeSize-Toast-Host")).toBeNull();

        await session!.navigate("https://www.twitch.tv/shroud");
        await waitFor(() => {
            expect(document.querySelector("#TubeSize-Toast-Host")).not.toBeNull();
        });
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({
            url: "https://www.twitch.tv/shroud",
            isFromPopup: false,
        });

        await session!.navigate("https://www.twitch.tv/directory");
        expect(document.querySelector("#TubeSize-Toast-Host")).toBeNull();

        await session!.navigate("https://kick.com/browse");
        expect(requests).toHaveLength(1);

        await session!.navigate("https://kick.com/xqc");
        await waitFor(() => {
            expect(document.querySelector("#TubeSize-Toast-Host")).not.toBeNull();
        });
        expect(requests).toHaveLength(2);
        expect(requests[1]).toMatchObject({
            url: "https://kick.com/xqc",
            isFromPopup: false,
        });
    });
});

describe("isSamePageNavigation", () => {
    test("treats hash-only changes as the same page and detects path, search, or origin changes", () => {
        expect(
            isSamePageNavigation(
                new URL("https://www.youtube.com/watch?v=I82j7AzMU80"),
                new URL("https://www.youtube.com/watch?v=I82j7AzMU80#comments"),
            ),
        ).toBe(true);
        expect(
            isSamePageNavigation(
                new URL("https://www.youtube.com/watch?v=I82j7AzMU80"),
                new URL("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
            ),
        ).toBe(false);
        expect(
            isSamePageNavigation(
                new URL("https://www.twitch.tv/directory"),
                new URL("https://www.twitch.tv/shroud"),
            ),
        ).toBe(false);
        expect(
            isSamePageNavigation(
                new URL("https://www.twitch.tv/shroud"),
                new URL("https://kick.com/shroud"),
            ),
        ).toBe(false);
    });
});

function dispatchLocationChange(oldHref: string, newHref: string) {
    const event = Object.assign(new Event("wxt:locationchange"), {
        oldUrl: new URL(oldHref),
        newUrl: new URL(newHref),
    });
    window.dispatchEvent(event);
}

function createFakeContentScriptContext() {
    const controller = new AbortController();
    const invalidatedCallbacks: Array<() => void> = [];

    const ctx = {
        get signal() {
            return controller.signal;
        },
        get isInvalid() {
            return controller.signal.aborted;
        },
        onInvalidated(cb: () => void) {
            invalidatedCallbacks.push(cb);
            return () => {
                const idx = invalidatedCallbacks.indexOf(cb);
                if (idx !== -1) invalidatedCallbacks.splice(idx, 1);
            };
        },
        addEventListener(
            target: EventTarget,
            type: string,
            handler: EventListenerOrEventListenerObject,
            options?: AddEventListenerOptions,
        ) {
            target.addEventListener(type, handler, { ...options, signal: controller.signal });
        },
    } as unknown as ContentScriptContext;

    const invalidate = () => {
        if (controller.signal.aborted) return;
        controller.abort();
        for (const cb of invalidatedCallbacks.splice(0)) cb();
    };

    return { ctx, invalidate };
}

describe("content script entrypoint", () => {
    test("forwards path/search wxt:locationchange events, skips hash-only changes, and cleans up on invalidation", async () => {
        const requests: EstimateMediaMessage[] = [];
        messageCleanups.push(
            onBackgroundMessage("estimateMedia", ({ data }) => {
                requests.push(data);
                if (data.url.includes("twitch.tv")) {
                    return { success: true, data: SAMPLE_TWITCH_LIVE };
                }
                return { success: true, data: HIGH_BITRATE_VOD };
            }),
        );

        document.body.append(createVideo(1080));
        window.history.replaceState({}, "", "/");

        const { ctx, invalidate } = createFakeContentScriptContext();
        try {
            await contentScript.main(ctx);
            expect(requests).toHaveLength(0);

            dispatchLocationChange(
                "https://www.twitch.tv/directory",
                "https://www.twitch.tv/shroud",
            );
            await waitFor(() => {
                expect(document.querySelector("#TubeSize-Toast-Host")).not.toBeNull();
            });
            expect(requests).toHaveLength(1);
            expect(requests[0]).toMatchObject({
                url: "https://www.twitch.tv/shroud",
                isFromPopup: false,
            });

            dispatchLocationChange(
                "https://www.twitch.tv/shroud",
                "https://www.twitch.tv/shroud#chat",
            );
            await new Promise((resolve) => setTimeout(resolve, 20));
            expect(requests).toHaveLength(1);
            expect(document.querySelector("#TubeSize-Toast-Host")).not.toBeNull();

            dispatchLocationChange(
                "https://www.youtube.com/watch?v=I82j7AzMU80",
                "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            );
            await waitFor(() => {
                expect(requests).toHaveLength(2);
            });
            expect(requests[1]?.url).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");

            invalidate();
            expect(document.querySelector("#TubeSize-Toast-Host")).toBeNull();

            dispatchLocationChange(
                "https://www.twitch.tv/directory",
                "https://www.twitch.tv/shroud",
            );
            await new Promise((resolve) => setTimeout(resolve, 20));
            expect(requests).toHaveLength(2);
        } finally {
            invalidate();
        }
    });

    test("mounts hover preview on top-frame YouTube and dismisses it on wxt:locationchange", async () => {
        jest.useFakeTimers();
        await saveSettings({ hoverPreviewEnabled: true, toasterEnabled: false });
        await saveMediaCache("youtube", "dQw4w9WgXcQ", HIGH_BITRATE_VOD, 3600);
        window.history.replaceState({}, "", "/");

        const card = document.createElement("ytd-rich-item-renderer");
        card.innerHTML = `
            <ytd-thumbnail>
                <a id="thumbnail" href="/watch?v=dQw4w9WgXcQ"><img /></a>
            </ytd-thumbnail>
        `;
        document.body.append(card);
        card.querySelector("ytd-thumbnail")!.getBoundingClientRect = () =>
            new DOMRect(100, 200, 320, 180);

        const { ctx, invalidate } = createFakeContentScriptContext();
        try {
            await contentScript.main(ctx);

            card.querySelector("img")!.dispatchEvent(
                new PointerEvent("pointerover", { bubbles: true }),
            );
            await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS);
            expect(document.querySelector("#TubeSize-Hover-Host")).not.toBeNull();

            dispatchLocationChange(
                "https://www.youtube.com/",
                "https://www.youtube.com/feed/subscriptions",
            );
            expect(document.querySelector("#TubeSize-Hover-Host")).toBeNull();
        } finally {
            invalidate();
        }
    });

    test("does not mount hover preview on non-YouTube pages or in iframes", async () => {
        jest.useFakeTimers();
        await saveSettings({ hoverPreviewEnabled: true, toasterEnabled: false });
        await saveMediaCache("youtube", "dQw4w9WgXcQ", HIGH_BITRATE_VOD, 3600);

        const card = document.createElement("ytd-rich-item-renderer");
        card.innerHTML = `
            <ytd-thumbnail>
                <a id="thumbnail" href="https://www.youtube.com/watch?v=dQw4w9WgXcQ"><img /></a>
            </ytd-thumbnail>
        `;
        document.body.append(card);
        card.querySelector("ytd-thumbnail")!.getBoundingClientRect = () =>
            new DOMRect(100, 200, 320, 180);

        // Non-YouTube page
        (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL(
            "https://www.twitch.tv/directory",
        );
        const twitchRun = createFakeContentScriptContext();
        try {
            await contentScript.main(twitchRun.ctx);
            card.querySelector("img")!.dispatchEvent(
                new PointerEvent("pointerover", { bubbles: true }),
            );
            await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS + 100);
            expect(document.querySelector("#TubeSize-Hover-Host")).toBeNull();
        } finally {
            twitchRun.invalidate();
        }

        // YouTube iframe (window !== window.top)
        (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL(
            "https://www.youtube.com/",
        );
        const originalTopDescriptor = Object.getOwnPropertyDescriptor(window, "top");
        Object.defineProperty(window, "top", {
            value: {},
            configurable: true,
        });
        const iframeRun = createFakeContentScriptContext();
        try {
            await contentScript.main(iframeRun.ctx);
            card.querySelector("img")!.dispatchEvent(
                new PointerEvent("pointerover", { bubbles: true }),
            );
            await jest.advanceTimersByTimeAsync(HOVER_DELAY_MS + 100);
            expect(document.querySelector("#TubeSize-Hover-Host")).toBeNull();
        } finally {
            iframeRun.invalidate();
            if (originalTopDescriptor) {
                Object.defineProperty(window, "top", originalTopDescriptor);
            }
        }
    });

    test("mounts, toggles scope, and unmounts the in-page YouTube playlist summary card on /playlist pages", async () => {
        const playlistRequests: EstimatePlaylistMessage[] = [];
        const snapshot: PlaylistEstimateSnapshot = {
            playlistId: "PLcontent001",
            status: "complete",
            title: "In-Page Course",
            counts: {
                discovered: 2,
                estimated: 2,
                watched: 1,
                skipped: 0,
                skipReasons: {},
                truncated: false,
            },
            buckets: {
                all: {
                    itemCount: 2,
                    estimatedCount: 2,
                    fallbackCounts: {},
                    estimate: {
                        platform: "youtube",
                        contentType: "vod",
                        title: "In-Page Course",
                        durationSeconds: 1200,
                        formats: [
                            {
                                kind: "vod",
                                resolution: 1080,
                                sizeBytes: 200_000_000,
                                sizePerSecondBytes: 166_666,
                            },
                        ],
                        audio: {
                            formatId: 0,
                            codec: "opus",
                            sizeBytes: 20_000_000,
                            bytesPerSecond: 16_666,
                            itags: [],
                        },
                    },
                },
                remaining: {
                    itemCount: 1,
                    estimatedCount: 1,
                    fallbackCounts: {},
                    estimate: {
                        platform: "youtube",
                        contentType: "vod",
                        title: "In-Page Course",
                        durationSeconds: 600,
                        formats: [
                            {
                                kind: "vod",
                                resolution: 1080,
                                sizeBytes: 100_000_000,
                                sizePerSecondBytes: 166_666,
                            },
                        ],
                        audio: {
                            formatId: 0,
                            codec: "opus",
                            sizeBytes: 10_000_000,
                            bytesPerSecond: 16_666,
                            itags: [],
                        },
                    },
                },
            },
        };

        messageCleanups.push(
            onBackgroundMessage("estimatePlaylist", ({ data }) => {
                playlistRequests.push(data);
                return { success: true, data: snapshot };
            }),
        );

        const initialScript = document.createElement("script");
        initialScript.textContent = "var ytInitialData = { metadata: {} };";
        document.body.append(initialScript);

        await session!.navigate("https://www.youtube.com/playlist?list=PLcontent001");

        await waitFor(() => {
            expect(document.querySelector("#TubeSize-Playlist-Host")).not.toBeNull();
        });

        expect(playlistRequests).toHaveLength(1);
        expect(playlistRequests[0]?.html).toContain("ytInitialData");

        const shadowRoot = document.querySelector("#TubeSize-Playlist-Host")!.shadowRoot!;
        // In-page view always includes audio: 200 MB + 20 MB = 220 MB
        expect(shadowRoot.textContent).toContain("In-Page Course");
        expect(shadowRoot.textContent).toContain("220 MB");

        const remainingBtn = [...shadowRoot.querySelectorAll("button")].find((btn) =>
            btn.textContent?.includes("Remaining (1)"),
        );
        remainingBtn!.click();
        expect(shadowRoot.textContent).toContain("110 MB");
        expect(playlistRequests).toHaveLength(1);

        // Navigating away from /playlist unmounts the card
        await session!.navigate("https://www.youtube.com/");
        expect(document.querySelector("#TubeSize-Playlist-Host")).toBeNull();
    });
});
