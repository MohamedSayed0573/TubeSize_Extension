import { describe, expect, spyOn, test } from "bun:test";

import { toOrigin } from "@shared/domain/domain";
import { toVideoKey } from "@shared/domain/platformUrl";

import { getAllSiteUsage, getAllWatchHistory, getVideoMetadataByVideoKey } from "@/db";
import { sendBackgroundMessage } from "@/messaging";

import { stubFetch } from "../../fetchStub";
import { waitFor } from "../../waitFor";
import { setupRpcRouterHarness } from "./helpers";

const { cleanups, ensureRpcRouterAttached, setSenderFrameUrl, setSenderTabUrl } =
    setupRpcRouterHarness();

describe("attachRpcRouter addUsage RPC", () => {
    test("routes addUsage with validation, single-flush persistence, and no watch history on non-platform origins", async () => {
        ensureRpcRouterAttached();

        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        const missingOrigin = await sendBackgroundMessage("addUsage", {
            downloaded: 500,
            uploaded: 0,
        });
        expect(missingOrigin).toEqual({
            success: false,
            message: "No origin in handleAddUsage",
        });

        setSenderTabUrl("https://example.com/watch");

        const usageOk = await sendBackgroundMessage("addUsage", { downloaded: 4096, uploaded: 0 });
        expect(usageOk).toEqual({ success: true, data: null });

        const siteRows = await getAllSiteUsage();
        expect(siteRows).toHaveLength(1);
        expect(siteRows[0]?.usage[toOrigin("https://example.com")!]).toBe(4096);
        expect(await getAllWatchHistory()).toEqual([]);

        const spoofedPayload = {
            downloaded: 0,
            uploaded: 2048,
            platform: "youtube",
            mediaId: "dQw4w9WgXcQ",
        };
        const spoofedResult = await sendBackgroundMessage("addUsage", spoofedPayload);
        expect(spoofedResult).toEqual({ success: true, data: null });
        expect((await getAllSiteUsage())[0]).toMatchObject({
            usage: { [toOrigin("https://example.com")!]: 6144 },
            uploads: { [toOrigin("https://example.com")!]: 2048 },
        });
        expect(await getAllWatchHistory()).toEqual([]);

        const usageInvalidBytes = await sendBackgroundMessage("addUsage", {
            downloaded: Number.NaN,
            uploaded: 0,
        });
        expect(usageInvalidBytes).toEqual({
            success: false,
            message: "Invalid usage bytes",
        });

        const usageZeroBytes = await sendBackgroundMessage("addUsage", {
            downloaded: 0,
            uploaded: 0,
        });
        expect(usageZeroBytes).toEqual({
            success: false,
            message: "Invalid usage bytes",
        });

        const usageNegativeBytes = await sendBackgroundMessage("addUsage", {
            downloaded: -5,
            uploaded: 0,
        });
        expect(usageNegativeBytes).toEqual({
            success: false,
            message: "Invalid usage bytes",
        });

        const usageOverflowFirst = await sendBackgroundMessage("addUsage", {
            downloaded: 1e308,
            uploaded: 0,
        });
        const usageOverflowSecond = await sendBackgroundMessage("addUsage", {
            downloaded: 1e308,
            uploaded: 0,
        });
        expect(usageOverflowFirst).toEqual({
            success: false,
            message: "Invalid usage bytes",
        });
        expect(usageOverflowSecond).toEqual({
            success: false,
            message: "Invalid usage bytes",
        });
        expect((await getAllSiteUsage())[0]?.usage[toOrigin("https://example.com")!]).toBe(6144);

        const usageAboveCap = await sendBackgroundMessage("addUsage", {
            downloaded: 1_000_000_000_001,
            uploaded: 0,
        });
        expect(usageAboveCap).toEqual({
            success: false,
            message: "Invalid usage bytes",
        });

        setSenderTabUrl("not-a-valid-url");
        const usageInvalidOrigin = await sendBackgroundMessage("addUsage", {
            downloaded: 100,
            uploaded: 0,
        });
        expect(usageInvalidOrigin).toEqual({
            success: false,
            message: "Invalid origin in handleAddUsage",
        });
    });

    test("derives siteUsage, watchHistory, and single-flight video metadata from trusted sender URLs on addUsage", async () => {
        ensureRpcRouterAttached();

        const liveLdJson = JSON.stringify({
            "@graph": [
                {
                    "@type": "VideoObject",
                    description: "Bridge Stream Title",
                    thumbnailUrl: "https://static-cdn.jtvnw.net/shroud.jpg",
                },
            ],
        });
        const fetchSpy = stubFetch(async (input) => {
            if (input.toString() === "https://www.twitch.tv/shroud") {
                return new Response(`<script type="application/ld+json">${liveLdJson}</script>`, {
                    status: 200,
                });
            }
            return new Response("Not found", { status: 404 });
        });

        setSenderTabUrl("https://www.twitch.tv/shroud");

        const [first, second] = await Promise.all([
            sendBackgroundMessage("addUsage", { downloaded: 1_500, uploaded: 0 }),
            sendBackgroundMessage("addUsage", { downloaded: 2_500, uploaded: 0 }),
        ]);
        expect(first).toEqual({ success: true, data: null });
        expect(second).toEqual({ success: true, data: null });

        await waitFor(async () => {
            expect(await getVideoMetadataByVideoKey(toVideoKey("twitch", "shroud"))).toMatchObject({
                videoKey: toVideoKey("twitch", "shroud"),
                type: "twitch",
                contentType: "live",
                channelName: "shroud",
                title: "Bridge Stream Title",
            });
        });

        expect((await getAllSiteUsage())[0]?.usage[toOrigin("https://www.twitch.tv")!]).toBe(4_000);
        expect((await getAllWatchHistory())[0]?.videos[toVideoKey("twitch", "shroud")]).toBe(4_000);
        expect(fetchSpy).toHaveBeenCalledTimes(1);

        setSenderTabUrl(undefined);
        setSenderFrameUrl("https://www.twitch.tv/shroud");
        expect(await sendBackgroundMessage("addUsage", { downloaded: 500, uploaded: 0 })).toEqual({
            success: true,
            data: null,
        });
        expect((await getAllSiteUsage())[0]?.usage[toOrigin("https://www.twitch.tv")!]).toBe(4_500);
        expect((await getAllWatchHistory())[0]?.videos[toVideoKey("twitch", "shroud")]).toBe(4_500);
        expect(fetchSpy).toHaveBeenCalledTimes(1);

        setSenderTabUrl("");
        setSenderFrameUrl("https://www.twitch.tv/shroud");
        expect(await sendBackgroundMessage("addUsage", { downloaded: 750, uploaded: 0 })).toEqual({
            success: true,
            data: null,
        });
        expect((await getAllSiteUsage())[0]?.usage[toOrigin("https://www.twitch.tv")!]).toBe(5_250);
        expect((await getAllWatchHistory())[0]?.videos[toVideoKey("twitch", "shroud")]).toBe(5_250);
    });

    test("ignores addUsage messages originating from chrome-extension or moz-extension tab or frame URLs", async () => {
        ensureRpcRouterAttached();

        setSenderTabUrl("chrome-extension://abcdef/dashboard.html#/daily");
        expect(await sendBackgroundMessage("addUsage", { downloaded: 2_048, uploaded: 0 })).toEqual(
            {
                success: true,
                data: null,
            },
        );

        setSenderTabUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
        setSenderFrameUrl("moz-extension://1234-5678/panel.html");
        expect(await sendBackgroundMessage("addUsage", { downloaded: 2_048, uploaded: 0 })).toEqual(
            {
                success: true,
                data: null,
            },
        );

        setSenderTabUrl(undefined);
        setSenderFrameUrl("chrome-extension://abcdef/popup.html");
        expect(await sendBackgroundMessage("addUsage", { downloaded: 2_048, uploaded: 0 })).toEqual(
            {
                success: true,
                data: null,
            },
        );

        expect(await getAllSiteUsage()).toEqual([]);
        expect(await getAllWatchHistory()).toEqual([]);
    });
});
