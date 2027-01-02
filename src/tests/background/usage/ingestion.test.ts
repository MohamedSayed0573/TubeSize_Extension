import { describe, expect, jest, spyOn, test } from "bun:test";

import { toVideoKey } from "@shared/domain/platformUrl";
import { setTrackingEnabled } from "@shared/domain/trackingPolicy";
import { fakeBrowser } from "@webext-core/fake-browser";

import {
    commitUsageBatch,
    getAllSiteUsage,
    getAllWatchHistory,
    getVideoMetadataByVideoKey,
} from "@/db";
import { createUsageTracker } from "@/entrypoints/background/usage";

import { fakeWebRequest } from "../../fakeWebRequest";
import { stubFetch } from "../../fetchStub";
import { waitFor } from "../../waitFor";
import {
    interceptTableWriteInTransaction,
    makeCompletedDetails,
    origin,
    setupUsageHarness,
} from "./helpers";

const { cleanups } = setupUsageHarness();

describe("atomic flush rollback, saturation, and recordSenderUsage", () => {
    test("restores both origins and videos merged with concurrent arrivals when siteUsage write fails", async () => {
        let shouldFail = true;
        const badgeSpy = spyOn(fakeBrowser.action, "setBadgeText");
        cleanups.push(() => badgeSpy.mockRestore());
        const recordMetadata = jest.fn(async () => {});

        const tracker = createUsageTracker({
            downloads: null,
            recordMetadata,
            commitUsageBatch: async (batch) => {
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
                    await waitFor(() => {
                        expect(tracker.hasPendingUsage).toBe(true);
                    });
                    throw new Error("siteUsage tx failed");
                }
                return commitUsageBatch(batch);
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

        await expect(tracker.flush()).rejects.toThrow("siteUsage tx failed");
        expect(tracker.hasPendingUsage).toBe(true);
        expect(await getAllSiteUsage()).toEqual([]);
        expect(await getAllWatchHistory()).toEqual([]);
        expect(badgeSpy).not.toHaveBeenCalled();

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
        expect(badgeSpy).toHaveBeenCalledTimes(1);
    });

    test("keeps unsaved bytes marked as uploads when a write fails", async () => {
        let shouldFail = true;
        const tracker = createUsageTracker({
            downloads: null,
            recordMetadata: async () => {},
            commitUsageBatch: async (batch) => {
                if (shouldFail) throw new Error("siteUsage tx failed");
                return commitUsageBatch(batch);
            },
        });
        const sender = { tab: { url: "https://example.com/album" } as chrome.tabs.Tab };
        await expect(
            tracker.recordSenderUsage(sender, { downloaded: 0, uploaded: 1_000 }),
        ).rejects.toThrow("siteUsage tx failed");

        shouldFail = false;
        await tracker.recordSenderUsage(sender, { downloaded: 300, uploaded: 20 });

        expect((await getAllSiteUsage())[0]).toMatchObject({
            usage: { [origin("https://example.com")]: 1_320 },
            uploads: { [origin("https://example.com")]: 1_020 },
        });
    });

    test("rolls back both siteUsage and watchHistory and skips badge refresh when watchHistory write fails inside the atomic transaction", async () => {
        let failWatchHistory = true;
        const badgeSpy = spyOn(fakeBrowser.action, "setBadgeText");
        cleanups.push(() => badgeSpy.mockRestore());
        const recordMetadata = jest.fn(async () => {});

        const tracker = createUsageTracker({
            downloads: null,
            recordMetadata,
        });
        const watchHistoryWrite = interceptTableWriteInTransaction(cleanups, "watchHistory", () => {
            if (failWatchHistory) {
                throw new Error("watchHistory write failed");
            }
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

        await expect(tracker.flush()).rejects.toThrow("watchHistory write failed");
        expect(watchHistoryWrite.writeCount).toBe(1);
        expect(tracker.hasPendingUsage).toBe(true);
        expect(await getAllSiteUsage()).toEqual([]);
        expect(await getAllWatchHistory()).toEqual([]);
        expect(badgeSpy).not.toHaveBeenCalled();
        expect(await fakeBrowser.action.getBadgeText({})).toBe("");

        failWatchHistory = false;
        await tracker.flush();

        expect(tracker.hasPendingUsage).toBe(false);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://www.twitch.tv")]: 2_000,
        });
        expect((await getAllWatchHistory())[0]?.videos).toEqual({
            [toVideoKey("twitch", "shroud")]: 2_000,
        });
        expect(badgeSpy).toHaveBeenCalledTimes(1);
        expect(await fakeBrowser.action.getBadgeText({})).toBe("2K");
    });

    test("does not restore already-committed usage when badge refresh throws", async () => {
        const badgeSpy = spyOn(fakeBrowser.action, "setBadgeText").mockImplementationOnce(
            async () => {
                throw new Error("badge unavailable");
            },
        );
        cleanups.push(() => badgeSpy.mockRestore());

        const tracker = createUsageTracker({
            downloads: null,
        });

        await expect(
            tracker.recordSenderUsage(
                { tab: { url: "https://example.com/article" } as chrome.tabs.Tab },
                { downloaded: 5_000, uploaded: 0 },
            ),
        ).rejects.toThrow("badge unavailable");

        expect(tracker.hasPendingUsage).toBe(false);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://example.com")]: 5_000,
        });
    });

    test("recordSenderUsage persists siteUsage, watchHistory, badge, and single-flight metadata while rejecting invalid inputs", async () => {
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
        });

        const firstCall = tracker.recordSenderUsage(
            {
                tab: { url: "https://kick.com/xqc" } as chrome.tabs.Tab,
                url: "https://cdn.example.com/player",
            },
            { downloaded: 8_192, uploaded: 0 },
        );
        const secondCall = tracker.recordSenderUsage(
            {
                tab: { url: "https://example.com/embed-host" } as chrome.tabs.Tab,
                url: "https://kick.com/xqc",
            },
            { downloaded: 2_048, uploaded: 0 },
        );

        await waitFor(() => {
            expect(fetchSpy).toHaveBeenCalledTimes(1);
        });
        resolveFetch(new Response(kickHtml, { status: 200 }));

        expect(await firstCall).toBeNull();
        expect(await secondCall).toBeNull();

        await waitFor(async () => {
            expect(await getVideoMetadataByVideoKey(toVideoKey("kick", "xqc"))).toMatchObject({
                title: "xQc Chunked Stream",
                channelName: "xqc",
                contentType: "live",
            });
        });

        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://kick.com")]: 8_192,
            [origin("https://example.com")]: 2_048,
        });
        expect((await getAllWatchHistory())[0]?.videos).toEqual({
            [toVideoKey("kick", "xqc")]: 10_240,
        });
        expect(await fakeBrowser.action.getBadgeText({})).toBe("10K");
        expect(fetchSpy).toHaveBeenCalledTimes(1);

        expect(
            await tracker.recordSenderUsage(
                { tab: { url: "https://www.twitch.tv/directory" } as chrome.tabs.Tab },
                { downloaded: 1_024, uploaded: 0 },
            ),
        ).toBeNull();
        expect((await getAllWatchHistory())[0]?.videos).toEqual({
            [toVideoKey("kick", "xqc")]: 10_240,
        });
        expect((await getAllSiteUsage())[0]?.usage[origin("https://www.twitch.tv")]).toBe(1_024);

        await expect(
            tracker.recordSenderUsage(
                { tab: { url: "not-a-valid-url" } as chrome.tabs.Tab },
                { downloaded: 999, uploaded: 0 },
            ),
        ).rejects.toThrow("Invalid origin in handleAddUsage");
        expect(
            await tracker.recordSenderUsage(
                { tab: { url: "chrome-extension://abcdef/dashboard.html" } as chrome.tabs.Tab },
                { downloaded: 5_000, uploaded: 0 },
            ),
        ).toBeNull();
        expect(
            await tracker.recordSenderUsage(
                {
                    tab: { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" } as chrome.tabs.Tab,
                    url: "moz-extension://1234/panel.html",
                },
                { downloaded: 5_000, uploaded: 0 },
            ),
        ).toBeNull();

        const validSender = { tab: { url: "https://example.com/page" } as chrome.tabs.Tab };
        await expect(
            tracker.recordSenderUsage(validSender, { downloaded: 0, uploaded: 0 }),
        ).rejects.toThrow("Invalid usage bytes");
        await expect(
            tracker.recordSenderUsage(validSender, { downloaded: -100, uploaded: 0 }),
        ).rejects.toThrow("Invalid usage bytes");
        await expect(
            tracker.recordSenderUsage(validSender, { downloaded: Number.NaN, uploaded: 0 }),
        ).rejects.toThrow("Invalid usage bytes");
        await expect(
            tracker.recordSenderUsage(validSender, {
                downloaded: Number.POSITIVE_INFINITY,
                uploaded: 0,
            }),
        ).rejects.toThrow("Invalid usage bytes");
        await expect(
            tracker.recordSenderUsage(validSender, { downloaded: 1e308, uploaded: 0 }),
        ).rejects.toThrow("Invalid usage bytes");
        await expect(
            tracker.recordSenderUsage(validSender, { downloaded: 100, uploaded: -5 }),
        ).rejects.toThrow("Invalid usage bytes");
        expect(tracker.hasPendingUsage).toBe(false);
    });

    test("saturates accumulated byte totals at Number.MAX_SAFE_INTEGER", async () => {
        const recordMetadata = jest.fn(async () => {});
        const tracker = createUsageTracker({ downloads: null, recordMetadata });
        cleanups.push(tracker.start());

        const ytUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
        const halfMax = Math.floor(Number.MAX_SAFE_INTEGER / 2) + 1_000;

        for (let i = 0; i < 2; i += 1) {
            fakeWebRequest.onCompleted.trigger(
                makeCompletedDetails({
                    type: "main_frame",
                    url: ytUrl,
                    responseHeaders: [{ name: "Content-Length", value: String(halfMax) }],
                }),
            );
        }
        await waitFor(() => {
            expect(tracker.hasPendingUsage).toBe(true);
        });
        await tracker.flush();

        expect((await getAllSiteUsage())[0]?.usage[origin("https://www.youtube.com")]).toBe(
            Number.MAX_SAFE_INTEGER,
        );
        expect((await getAllWatchHistory())[0]?.videos[toVideoKey("youtube", "dQw4w9WgXcQ")]).toBe(
            Number.MAX_SAFE_INTEGER,
        );
    });

    test("flushes pending usage and refreshes the badge when tracking is paused and resumed", async () => {
        const tracker = createUsageTracker({ downloads: null });
        cleanups.push(tracker.start());
        const tab = await fakeBrowser.tabs.create({ url: "https://example.com/page" });
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId: tab.id,
                responseHeaders: [{ name: "Content-Length", value: "4000" }],
            }),
        );
        await waitFor(() => {
            expect(tracker.hasPendingUsage).toBe(true);
        });
        expect(await getAllSiteUsage()).toEqual([]);

        await setTrackingEnabled(false);
        await waitFor(async () => {
            expect(await fakeBrowser.action.getBadgeText({})).toBe("OFF");
        });
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://example.com")]: 4_000,
        });

        await setTrackingEnabled(true);
        await waitFor(async () => {
            expect(await fakeBrowser.action.getBadgeText({})).toBe("4K");
        });
    });

    test("skips recording sender usage when tracking is paused", async () => {
        await setTrackingEnabled(false);
        const tracker = createUsageTracker({ downloads: null });

        expect(
            await tracker.recordSenderUsage(
                { tab: { url: "https://example.com/page" } as chrome.tabs.Tab },
                { downloaded: 4_000, uploaded: 0 },
            ),
        ).toBeNull();
        expect(await getAllSiteUsage()).toEqual([]);
    });
});
