import { describe, expect, test } from "bun:test";

import type { PlaylistEstimateSnapshot } from "@app-types/platforms.types";
import type { EstimatePlaylistMessage } from "@app-types/types";
import { waitFor } from "@testing-library/dom";

import { onBackgroundMessage, sendTabMessage } from "@/messaging";

import { setupContentSessionHarness } from "./helpers";

describe("contentSession YouTube playlist summary", () => {
    const { messageCleanups, getSession } = setupContentSessionHarness();

    test("mounts inline inside the YouTube playlist sidebar with Estimate playlist button, renders exact audio-inclusive tiers without MB/min, and unmounts on navigation", async () => {
        const playlistRequests: EstimatePlaylistMessage[] = [];
        const idleSnapshot: PlaylistEstimateSnapshot = {
            playlistId: "PLcontent001",
            status: "idle",
            durationSeconds: 0,
            hasAudio: false,
            counts: { discovered: 0, estimated: 0, skipped: 0, truncated: false },
            formats: [],
        };
        const completeSnapshot: PlaylistEstimateSnapshot = {
            playlistId: "PLcontent001",
            status: "complete",
            title: "In-Page Course",
            durationSeconds: 1200,
            hasAudio: true,
            counts: { discovered: 2, estimated: 2, skipped: 0, truncated: false },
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
                    videoSizeBytes: 120_000_000,
                    audioSizeBytes: 20_000_000,
                    durationSeconds: 1200,
                },
            ],
        };

        messageCleanups.push(
            onBackgroundMessage("estimatePlaylist", ({ data }) => {
                playlistRequests.push(data);
                return {
                    success: true,
                    data: data.intent === "peek" ? idleSnapshot : completeSnapshot,
                };
            }),
        );

        document.body.innerHTML = `
            <ytd-browse page-subtype="playlist">
                <yt-page-header-renderer>
                    <yt-page-header-view-model>
                        <div class="ytPageHeaderViewModelHeadlineInfo">
                            <h1 style="color: rgb(255, 255, 255)">In-Page Course</h1>
                            <yt-flexible-actions-view-model>
                                <div class="ytFlexibleActionsViewModelActionRow">
                                    <button>Play all</button>
                                </div>
                            </yt-flexible-actions-view-model>
                        </div>
                    </yt-page-header-view-model>
                </yt-page-header-renderer>
            </ytd-browse>
        `;
        const initialScript = document.createElement("script");
        initialScript.textContent = "var ytInitialData = { metadata: {} };";
        document.body.append(initialScript);

        await getSession().navigate("https://www.youtube.com/playlist?list=PLcontent001");

        await waitFor(() => {
            expect(document.querySelector("#TubeSize-Playlist-Host")).not.toBeNull();
            expect(playlistRequests).toHaveLength(1);
        });

        const host = document.querySelector("#TubeSize-Playlist-Host")!;
        const anchor = document.querySelector("yt-flexible-actions-view-model")!;
        expect(host.previousElementSibling).toBe(anchor);
        expect(playlistRequests[0]?.intent).toBe("peek");

        const shadowRoot = host.shadowRoot!;
        expect(shadowRoot.textContent).toContain("Estimate playlist");
        expect(shadowRoot.textContent).toContain("This may take a moment");

        const estimateBtn = [...shadowRoot.querySelectorAll("button")].find((btn) =>
            btn.textContent?.includes("Estimate playlist"),
        );
        estimateBtn!.click();

        await waitFor(() => {
            expect(shadowRoot.textContent).toContain("110 MB");
        });

        expect(playlistRequests).toHaveLength(2);
        expect(playlistRequests[1]?.intent).toBe("start");
        expect(playlistRequests[1]?.html).toContain("ytInitialData");
        expect(shadowRoot.textContent).toContain("1080p");
        expect(shadowRoot.textContent).toContain("1/2 videos");
        expect(shadowRoot.textContent).toContain("720p");
        expect(shadowRoot.textContent).toContain("140 MB");
        expect(shadowRoot.textContent).not.toContain("/min");
        expect(shadowRoot.querySelector("button[aria-label='Dismiss']")).toBeNull();

        await getSession().navigate("https://www.youtube.com/");
        expect(document.querySelector("#TubeSize-Playlist-Host")).toBeNull();
    });

    test("proxies fetchYoutubeContinuation same-origin from mounted YouTube tabs", async () => {
        const originalFetch = globalThis.fetch;
        const originalTabSend = chrome.tabs.sendMessage;
        const fetchedUrls: string[] = [];

        messageCleanups.push(
            onBackgroundMessage("estimatePlaylist", () => ({
                success: true,
                data: {
                    playlistId: "PLproxy001",
                    status: "idle",
                    durationSeconds: 0,
                    hasAudio: false,
                    counts: { discovered: 0, estimated: 0, skipped: 0, truncated: false },
                    formats: [],
                },
            })),
        );

        chrome.tabs.sendMessage = ((
            _tabId: number,
            message: unknown,
            _options: unknown,
            callback?: (response: unknown) => void,
        ) => {
            chrome.runtime.sendMessage(message, (res) => callback?.(res));
        }) as typeof chrome.tabs.sendMessage;

        globalThis.fetch = (async (input: string | URL | Request) => {
            fetchedUrls.push(
                typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
            );
            return new Response(
                JSON.stringify({
                    onResponseReceivedActions: [
                        {
                            appendContinuationItemsAction: {
                                continuationItems: [
                                    { playlistVideoRenderer: { videoId: "vid00000101" } },
                                ],
                            },
                        },
                    ],
                }),
                { status: 200, headers: { "Content-Type": "application/json" } },
            );
        }) as unknown as typeof fetch;

        try {
            window.history.replaceState({}, "", "https://www.youtube.com/playlist?list=PLproxy001");
            await getSession().navigate("https://www.youtube.com/playlist?list=PLproxy001");

            const response = await sendTabMessage(
                "fetchYoutubeContinuation",
                {
                    token: "tok-proxy-1",
                    innertubeKey: "AIzaTestKey",
                    clientVersion: "2.2026",
                    visitorData: "vis-1",
                },
                1,
            );

            expect(response.success).toBe(true);
            expect(fetchedUrls).toEqual(["/youtubei/v1/browse?key=AIzaTestKey"]);
        } finally {
            globalThis.fetch = originalFetch;
            chrome.tabs.sendMessage = originalTabSend;
        }
    });
});
