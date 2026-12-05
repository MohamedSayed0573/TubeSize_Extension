import { describe, expect, jest, test } from "bun:test";

import { toVideoKey } from "@lib/platformUrl";
import {
    evaluateTrackingPolicy,
    parseExcludedSite,
    type TrackingPolicy,
} from "@lib/trackingPolicy";
import { waitFor } from "@testing-library/dom";
import { fakeBrowser } from "@webext-core/fake-browser";

import {
    addSiteUsage,
    addWatchHistory,
    getAllSiteUsage,
    getAllWatchHistory,
    getVideoMetadataByVideoKey,
} from "@/db";
import { createUsageTracker } from "@/entrypoints/background/usage";

import { fakeWebRequest } from "../../fakeWebRequest";
import { stubFetch } from "../../fetchStub";
import { flushMacrotask, makeCompletedDetails, origin, setupUsageHarness } from "./helpers";

const { cleanups } = setupUsageHarness();

describe("two-phase rollback, saturation, and recordTabUsage", () => {
    test("restores both origins and videos merged with concurrent arrivals when siteUsage write fails", async () => {
        let shouldFail = true;
        const refreshBadge = jest.fn(async () => {});
        const recordMetadata = jest.fn(async () => {});

        const tracker = createUsageTracker({
            downloads: null,
            recordMetadata,
            refreshBadge,
            writeSiteUsage: async (batch) => {
                if (shouldFail) {
                    fakeWebRequest.onCompleted.trigger(
                        makeCompletedDetails({
                            type: "main_frame",
                            url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                            responseHeaders: [{ name: "Content-Length", value: "400" }],
                        }),
                    );
                    fakeWebRequest.onCompleted.trigger(
                        makeCompletedDetails({
                            type: "main_frame",
                            url: "https://kick.com/xqc",
                            responseHeaders: [{ name: "Content-Length", value: "900" }],
                        }),
                    );
                    await flushMacrotask();
                    throw new Error("siteUsage tx failed");
                }
                await addSiteUsage(batch);
            },
        });
        cleanups.push(tracker.start());

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                type: "main_frame",
                url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                responseHeaders: [{ name: "Content-Length", value: "1000" }],
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                type: "main_frame",
                url: "https://example.com/page",
                responseHeaders: [{ name: "Content-Length", value: "250" }],
            }),
        );
        await waitFor(() => {
            expect(tracker.hasPendingUsage).toBe(true);
        });
        await flushMacrotask();

        await expect(tracker.flush()).rejects.toThrow("siteUsage tx failed");
        expect(tracker.hasPendingUsage).toBe(true);
        expect(await getAllSiteUsage()).toEqual([]);
        expect(await getAllWatchHistory()).toEqual([]);
        expect(refreshBadge).not.toHaveBeenCalled();

        shouldFail = false;
        await tracker.flush();

        expect(tracker.hasPendingUsage).toBe(false);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://www.youtube.com")]: 1_400,
            [origin("https://example.com")]: 250,
            [origin("https://kick.com")]: 900,
        });
        expect((await getAllWatchHistory())[0]?.videos).toEqual({
            [toVideoKey("youtube", "dQw4w9WgXcQ")]: 1_400,
            [toVideoKey("kick", "xqc")]: 900,
        });
        expect(refreshBadge).toHaveBeenCalledTimes(1);
    });

    test("restores only videos and still refreshes badge when watchHistory write fails after siteUsage commits", async () => {
        let failWatchHistory = true;
        const recordMetadata = jest.fn(async () => {});

        const tracker = createUsageTracker({
            downloads: null,
            recordMetadata,
            writeWatchHistory: async (batch) => {
                if (failWatchHistory) {
                    fakeWebRequest.onCompleted.trigger(
                        makeCompletedDetails({
                            type: "main_frame",
                            url: "https://www.twitch.tv/shroud",
                            responseHeaders: [{ name: "Content-Length", value: "1000" }],
                        }),
                    );
                    await flushMacrotask();
                    throw new Error("watchHistory tx failed");
                }
                await addWatchHistory(batch);
            },
        });
        cleanups.push(tracker.start());

        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                type: "main_frame",
                url: "https://www.twitch.tv/shroud",
                responseHeaders: [{ name: "Content-Length", value: "2000" }],
            }),
        );
        await waitFor(() => {
            expect(tracker.hasPendingUsage).toBe(true);
        });

        await expect(tracker.flush()).rejects.toThrow("watchHistory tx failed");
        expect(tracker.hasPendingUsage).toBe(true);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://www.twitch.tv")]: 2_000,
        });
        expect(await getAllWatchHistory()).toEqual([]);
        expect(await fakeBrowser.action.getBadgeText({})).toBe("2K");

        failWatchHistory = false;
        await tracker.flush();

        expect(tracker.hasPendingUsage).toBe(false);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://www.twitch.tv")]: 3_000,
        });
        expect((await getAllWatchHistory())[0]?.videos).toEqual({
            [toVideoKey("twitch", "shroud")]: 3_000,
        });
        expect(await fakeBrowser.action.getBadgeText({})).toBe("3K");
    });

    test("does not restore already-committed usage when badge refresh throws", async () => {
        const tracker = createUsageTracker({
            downloads: null,
            refreshBadge: async () => {
                throw new Error("badge unavailable");
            },
        });

        await expect(tracker.recordTabUsage("https://example.com/article", 5_000)).rejects.toThrow(
            "badge unavailable",
        );

        expect(tracker.hasPendingUsage).toBe(false);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://example.com")]: 5_000,
        });
    });

    test("recordTabUsage persists siteUsage, watchHistory, badge, and single-flight metadata while rejecting invalid inputs", async () => {
        const writeSiteUsage = jest.fn(addSiteUsage);
        const writeWatchHistory = jest.fn(addWatchHistory);
        const refreshBadge = jest.fn(async () => {});
        const kickHtml = `<html><head>
            <meta property="og:title" content="xQc Chunked Stream" />
            <meta property="og:image" content="https://kick.com/xqc.jpg" />
        </head></html>`;

        let resolveFetch!: (res: Response) => void;
        const fetchSpy = stubFetch(
            () =>
                new Promise<Response>((resolve) => {
                    resolveFetch = resolve;
                }),
        );

        const tracker = createUsageTracker({
            downloads: null,
            writeSiteUsage,
            writeWatchHistory,
            refreshBadge,
        });

        const firstCall = tracker.recordTabUsage(
            "https://kick.com/xqc",
            8_192,
            "https://cdn.example.com/player",
        );
        const secondCall = tracker.recordTabUsage(
            "https://example.com/embed-host",
            2_048,
            "https://kick.com/xqc",
        );

        await waitFor(() => {
            expect(fetchSpy).toHaveBeenCalledTimes(1);
        });
        resolveFetch(new Response(kickHtml, { status: 200 }));

        expect(await firstCall).toBe(true);
        expect(await secondCall).toBe(true);

        await waitFor(async () => {
            expect(await getVideoMetadataByVideoKey(toVideoKey("kick", "xqc"))).toMatchObject({
                title: "xQc Chunked Stream",
                channelName: "xqc",
                contentType: "live",
            });
        });

        expect(writeSiteUsage).toHaveBeenCalledTimes(2);
        expect(writeWatchHistory).toHaveBeenCalledTimes(2);
        expect(refreshBadge).toHaveBeenCalledTimes(2);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://kick.com")]: 8_192,
            [origin("https://example.com")]: 2_048,
        });
        expect((await getAllWatchHistory())[0]?.videos).toEqual({
            [toVideoKey("kick", "xqc")]: 10_240,
        });
        expect(fetchSpy).toHaveBeenCalledTimes(1);

        expect(await tracker.recordTabUsage("https://www.twitch.tv/directory", 1_024)).toBe(true);
        expect(writeWatchHistory).toHaveBeenCalledTimes(2);
        expect((await getAllSiteUsage())[0]?.usage[origin("https://www.twitch.tv")]).toBe(1_024);

        expect(await tracker.recordTabUsage("not-a-valid-url", 999)).toBe(false);
        expect(
            await tracker.recordTabUsage("chrome-extension://abcdef/dashboard.html", 5_000),
        ).toBe(false);
        expect(
            await tracker.recordTabUsage(
                "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                5_000,
                "moz-extension://1234/panel.html",
            ),
        ).toBe(false);
        expect(await tracker.recordTabUsage("https://example.com/page", 0)).toBe(false);
        expect(await tracker.recordTabUsage("https://example.com/page", -100)).toBe(false);
        expect(await tracker.recordTabUsage("https://example.com/page", Number.NaN)).toBe(false);
        expect(
            await tracker.recordTabUsage("https://example.com/page", Number.POSITIVE_INFINITY),
        ).toBe(false);
        expect(await tracker.recordTabUsage("https://example.com/page", 1e308)).toBe(false);
        expect(tracker.hasPendingUsage).toBe(false);
    });

    test("saturates accumulated byte totals at Number.MAX_SAFE_INTEGER", async () => {
        const recordMetadata = jest.fn(async () => {});
        const tracker = createUsageTracker({ downloads: null, recordMetadata });
        const ytUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
        const halfMax = Math.floor(Number.MAX_SAFE_INTEGER / 2) + 1_000;

        expect(await tracker.recordTabUsage(ytUrl, halfMax)).toBe(true);
        expect(await tracker.recordTabUsage(ytUrl, halfMax)).toBe(true);

        expect((await getAllSiteUsage())[0]?.usage[origin("https://www.youtube.com")]).toBe(
            Number.MAX_SAFE_INTEGER,
        );
        expect((await getAllWatchHistory())[0]?.videos[toVideoKey("youtube", "dQw4w9WgXcQ")]).toBe(
            Number.MAX_SAFE_INTEGER,
        );
    });

    test("enforces trackingPolicy for paused state, excluded tabs, excluded embedded platforms, and cold-start hydration", async () => {
        let activePolicy: TrackingPolicy = {
            trackingEnabled: false,
            excludedSites: [],
        };
        let releaseHydration!: () => void;
        const hydrationGate = new Promise<void>((resolve) => {
            releaseHydration = resolve;
        });
        let hydrated = false;

        const trackingPolicy = {
            ensureLoaded: async () => {
                await hydrationGate;
                hydrated = true;
                return activePolicy;
            },
            evaluate: (urlOrOrigin: string) =>
                evaluateTrackingPolicy(
                    hydrated
                        ? activePolicy
                        : {
                              trackingEnabled: true,
                              excludedSites: [],
                          },
                    urlOrOrigin,
                ),
        };

        const recordMetadata = jest.fn(async () => {});
        const tracker = createUsageTracker({ downloads: null, recordMetadata, trackingPolicy });

        const pendingRecord = tracker.recordTabUsage("https://example.com/cold-start", 4_000);
        releaseHydration();
        expect(await pendingRecord).toBe(false);
        expect(await getAllSiteUsage()).toEqual([]);

        activePolicy = {
            trackingEnabled: true,
            excludedSites: [parseExcludedSite("example.org")!, parseExcludedSite("youtube.com")!],
        };

        expect(await tracker.recordTabUsage("https://sub.example.org/app", 2_000)).toBe(false);
        expect(
            await tracker.recordTabUsage("https://www.youtube.com/watch?v=dQw4w9WgXcQ", 3_000),
        ).toBe(false);

        expect(
            await tracker.recordTabUsage(
                "https://blog.example.com/post",
                5_000,
                "https://www.youtube.com/embed/bHQqvYy5KYo?enablejsapi=1",
            ),
        ).toBe(true);

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://blog.example.com")]: 5_000,
        });
        expect(await getAllWatchHistory()).toEqual([]);
        expect(recordMetadata).not.toHaveBeenCalled();
    });
});
