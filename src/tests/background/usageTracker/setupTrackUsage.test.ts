import { describe, expect, spyOn, test } from "bun:test";

import { toVideoKey } from "@lib/platformUrl";
import { waitFor } from "@testing-library/dom";
import { fakeBrowser } from "@webext-core/fake-browser";

import { addVideoMetadata, getAllSiteUsage, getAllWatchHistory } from "@/db";
import {
    createManifestObserver,
    type ManifestObserverStorage,
} from "@/entrypoints/background/manifestObserver";
import { createUsageIngestion } from "@/entrypoints/background/usageIngestion";
import { setupTrackUsage } from "@/entrypoints/background/usageTracker";

import { fakeWebRequest } from "../../fakeWebRequest";
import { makeDetails, origin, setupUsageTrackerHarness } from "./helpers";

const { cleanups } = setupUsageTrackerHarness();

describe("setupTrackUsage", () => {
    test("flushes pending buffered usage immediately when a tab closes", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        const ingestion = createUsageIngestion();
        const teardown = setupTrackUsage(ingestion);
        cleanups.push(teardown);

        expect(fakeWebRequest.onCompleted.hasListeners()).toBe(true);
        expect(fakeWebRequest.onCompleted.getRegistrations()).toEqual([
            {
                filter: { urls: ["<all_urls>"] },
                extraInfoSpec: ["responseHeaders", "extraHeaders"],
            },
        ]);

        const tab = await fakeBrowser.tabs.create({ url: "https://example.com/closing" });
        fakeWebRequest.onCompleted.trigger(
            makeDetails({
                tabId: tab.id,
                url: "https://cdn.example.net/bundle.js",
                initiator: "https://example.com",
                responseHeaders: [{ name: "Content-Length", value: "15000" }],
            }),
        );
        await waitFor(() => {
            expect(ingestion.hasPendingUsage).toBe(true);
        });

        await fakeBrowser.tabs.onRemoved.trigger(tab.id!, {
            windowId: tab.windowId ?? 1,
            isWindowClosing: false,
        });
        await waitFor(async () => {
            expect(await fakeBrowser.action.getBadgeText({})).toBe("15K");
        });

        expect(ingestion.hasPendingUsage).toBe(false);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://example.com")]: 15_000,
        });
        expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    test("skips flush on tab close when nothing is buffered and logs flush failures", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        const writeSiteUsage = spyOn({ write: async () => {} }, "write").mockRejectedValue(
            new Error("idb unavailable"),
        );
        const ingestion = createUsageIngestion({
            writeSiteUsage,
        });
        const teardown = setupTrackUsage(ingestion);
        cleanups.push(teardown);

        await fakeBrowser.tabs.onRemoved.trigger(1, {
            windowId: 1,
            isWindowClosing: false,
        });
        await Promise.resolve();
        expect(writeSiteUsage).not.toHaveBeenCalled();

        ingestion.bufferTabUsage("https://example.com/page", 4_000);
        await fakeBrowser.tabs.onRemoved.trigger(1, {
            windowId: 1,
            isWindowClosing: false,
        });
        await waitFor(() => {
            expect(consoleErrorSpy).toHaveBeenCalledWith(
                "Failed to flush usage on tab close:",
                expect.any(Error),
            );
        });

        expect(writeSiteUsage).toHaveBeenCalledTimes(1);

        teardown();
        expect(fakeWebRequest.onCompleted.hasListeners()).toBe(false);
        await fakeBrowser.tabs.onRemoved.trigger(2, {
            windowId: 1,
            isWindowClosing: false,
        });
        await Promise.resolve();
        expect(writeSiteUsage).toHaveBeenCalledTimes(1);
    });

    test("clears manifestObserver on main_frame navigation and attributes embedded sub_frame bytes to watchHistory", async () => {
        await addVideoMetadata({
            type: "youtube",
            mediaId: "bHQqvYy5KYo",
            title: "Google I/O 2011",
            channelName: "Google Developers",
            channelUrl: "https://www.youtube.com/@googledevelopers",
            thumbnailUrl: "",
        });

        const ingestion = createUsageIngestion();
        const registry = createManifestObserver({ storage: null });
        const teardown = setupTrackUsage(ingestion, undefined, registry);
        cleanups.push(teardown);

        expect(fakeWebRequest.onBeforeRequest.getRegistrations()).toEqual([
            {
                filter: {
                    urls: ["<all_urls>"],
                    types: ["main_frame", "sub_frame"],
                },
            },
        ]);

        const tab = await fakeBrowser.tabs.create({
            url: "https://developers.google.com/youtube/iframe_api_reference",
        });
        const tabId = tab.id!;

        fakeWebRequest.onBeforeRequest.trigger(
            makeDetails({
                tabId,
                frameId: 7,
                type: "sub_frame",
                url: "https://www.youtube.com/embed/bHQqvYy5KYo?enablejsapi=1",
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeDetails({
                tabId,
                frameId: 0,
                type: "xmlhttprequest",
                url: "https://cdn.example.com/lesson-1/master.m3u8",
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeDetails({
                tabId,
                frameId: 7,
                type: "xmlhttprequest",
                url: "https://rr1---sn-example.googlevideo.com/videoplayback?id=1",
                initiator: "https://www.youtube.com",
                responseHeaders: [{ name: "Content-Length", value: "250000" }],
            }),
        );
        await waitFor(() => {
            expect(ingestion.hasPendingUsage).toBe(true);
        });
        await ingestion.flush();

        expect(await registry.getManifests(tabId)).toHaveLength(1);
        expect((await getAllSiteUsage())[0]?.usage).toEqual({
            [origin("https://developers.google.com")]: 250_000,
        });
        expect((await getAllWatchHistory())[0]?.videos).toEqual({
            [toVideoKey("youtube", "bHQqvYy5KYo")]: 250_000,
        });

        fakeWebRequest.onBeforeRequest.trigger(
            makeDetails({
                tabId,
                type: "main_frame",
                url: "https://developers.google.com/next",
            }),
        );
        expect(await registry.getManifests(tabId)).toEqual([]);

        teardown();
        expect(fakeWebRequest.onBeforeRequest.hasListeners()).toBe(false);
        expect(fakeWebRequest.onCompleted.hasListeners()).toBe(false);
    });

    test("clears manifestObserver on SPA URL changes while preserving manifests across initial commit and hash jumps", async () => {
        const ingestion = createUsageIngestion();
        const registry = createManifestObserver({ storage: null });
        cleanups.push(setupTrackUsage(ingestion, undefined, registry));

        const tab = await fakeBrowser.tabs.create({ url: "https://www.twitch.tv/shroud" });
        const tabId = tab.id!;

        fakeWebRequest.onBeforeRequest.trigger(
            makeDetails({
                tabId,
                type: "main_frame",
                url: "https://www.twitch.tv/shroud",
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeDetails({
                tabId,
                frameId: 0,
                type: "xmlhttprequest",
                url: "https://usher.ttvnw.net/api/channel/hls/shroud.m3u8",
            }),
        );

        // Initial URL commit matching main_frame keeps manifests intact.
        await fakeBrowser.tabs.onUpdated.trigger(
            tabId,
            { url: "https://www.twitch.tv/shroud" },
            tab,
        );
        expect(await registry.getManifests(tabId)).toHaveLength(1);

        // Hash-only navigation keeps manifests intact.
        await fakeBrowser.tabs.onUpdated.trigger(
            tabId,
            { url: "https://www.twitch.tv/shroud#chat" },
            tab,
        );
        expect(await registry.getManifests(tabId)).toHaveLength(1);

        // SPA navigation to a different path clears stale manifests.
        await fakeBrowser.tabs.onUpdated.trigger(
            tabId,
            { url: "https://www.twitch.tv/directory" },
            tab,
        );
        expect(await registry.getManifests(tabId)).toEqual([]);
    });

    test("clears hydrated manifestObserver entries on the first SPA URL change after a worker restart", async () => {
        let persisted: Awaited<ReturnType<ManifestObserverStorage["get"]>> = null;
        const storage: ManifestObserverStorage = {
            get: async () => persisted,
            set: async (value) => {
                persisted = value;
            },
        };

        const tab = await fakeBrowser.tabs.create({ url: "https://www.twitch.tv/shroud" });
        const tabId = tab.id!;

        // Worker instance 1 observes a stream manifest and persists it to session storage.
        const registry1 = createManifestObserver({ storage });
        const teardown1 = setupTrackUsage(createUsageIngestion(), undefined, registry1);
        fakeWebRequest.onBeforeRequest.trigger(
            makeDetails({
                tabId,
                type: "main_frame",
                url: "https://www.twitch.tv/shroud",
            }),
        );
        fakeWebRequest.onCompleted.trigger(
            makeDetails({
                tabId,
                frameId: 0,
                type: "xmlhttprequest",
                url: "https://usher.ttvnw.net/api/channel/hls/shroud.m3u8",
            }),
        );
        expect(await registry1.getManifests(tabId)).toHaveLength(1);
        teardown1();

        // Worker instance 2 starts with an empty in-memory lastTabUrl map and hydrated storage.
        const registry2 = createManifestObserver({ storage });
        cleanups.push(setupTrackUsage(createUsageIngestion(), undefined, registry2));

        // First SPA navigation after restart clears the persisted stream manifest.
        await fakeBrowser.tabs.onUpdated.trigger(
            tabId,
            { url: "https://www.twitch.tv/directory" },
            tab,
        );
        expect(await registry2.getManifests(tabId)).toEqual([]);
    });
});
