import { afterEach, describe, expect, spyOn, test } from "bun:test";

import type { SettingsMap } from "@app-types/types";
import CONFIG from "@lib/constants";
import {
    getPopupIncludeAudio,
    getSettings,
    saveSettings,
    setPopupIncludeAudio,
    watchSettings,
} from "@lib/settings";
import { parseExcludedSite } from "@lib/trackingPolicy";
import { fakeBrowser } from "@webext-core/fake-browser";

import { waitFor } from "./render";

describe("settings", () => {
    const cleanups: Array<() => void> = [];

    afterEach(() => {
        for (const cleanup of cleanups.splice(0)) {
            cleanup();
        }
    });

    test("returns default values when sync storage is empty", async () => {
        expect(await getSettings()).toEqual({
            toasterEnabled: CONFIG.DEFAULT_TOASTER_ENABLED,
            toasterThreshold: CONFIG.DEFAULT_TOASTER_THRESHOLD,
            cacheTTL: CONFIG.DEFAULT_CACHE_TTL,
            advancedView: CONFIG.DEFAULT_ADVANCED_VIEW,
            hoverPreviewEnabled: CONFIG.DEFAULT_HOVER_PREVIEW_ENABLED,
            trackingEnabled: CONFIG.DEFAULT_TRACKING_ENABLED,
            excludeLocalAddresses: CONFIG.DEFAULT_EXCLUDE_LOCAL_ADDRESSES,
            excludedSites: [],
        });
        expect(await getPopupIncludeAudio()).toBe(CONFIG.DEFAULT_INCLUDE_AUDIO);
    });

    test("persists partial updates without clobbering other settings and sanitizes excludedSites", async () => {
        await saveSettings({ toasterEnabled: false, toasterThreshold: 750 });
        await saveSettings({
            advancedView: true,
            cacheTTL: 3600,
            hoverPreviewEnabled: false,
            trackingEnabled: false,
            excludeLocalAddresses: true,
            excludedSites: [
                parseExcludedSite("example.com")!,
                parseExcludedSite("192.168.1.55/24")!,
                parseExcludedSite("example.com")!,
            ],
        });

        expect(await getSettings()).toEqual({
            toasterEnabled: false,
            toasterThreshold: 750,
            cacheTTL: 3600,
            advancedView: true,
            hoverPreviewEnabled: false,
            trackingEnabled: false,
            excludeLocalAddresses: true,
            excludedSites: [
                parseExcludedSite("example.com")!,
                parseExcludedSite("192.168.1.0/24")!,
            ],
        });

        await fakeBrowser.storage.sync.set({
            excludedSites: ["*.Test.ORG", "bad host", 123, "test.org"],
        });
        expect((await getSettings()).excludedSites).toEqual([parseExcludedSite("test.org")!]);

        await setPopupIncludeAudio(false);
        expect(await getPopupIncludeAudio()).toBe(false);
    });

    test("watchSettings notifies with consistent full settings and ignores popup-only includeAudio changes", async () => {
        const snapshots: SettingsMap[] = [];
        const unwatch = watchSettings((next) => {
            snapshots.push(next);
        });
        cleanups.push(unwatch);

        await saveSettings({ hoverPreviewEnabled: false });

        await waitFor(() => {
            expect(snapshots).toHaveLength(1);
        });
        expect(snapshots[0]).toEqual({
            toasterEnabled: CONFIG.DEFAULT_TOASTER_ENABLED,
            toasterThreshold: CONFIG.DEFAULT_TOASTER_THRESHOLD,
            cacheTTL: CONFIG.DEFAULT_CACHE_TTL,
            advancedView: CONFIG.DEFAULT_ADVANCED_VIEW,
            hoverPreviewEnabled: false,
            trackingEnabled: CONFIG.DEFAULT_TRACKING_ENABLED,
            excludeLocalAddresses: CONFIG.DEFAULT_EXCLUDE_LOCAL_ADDRESSES,
            excludedSites: [],
        });

        await setPopupIncludeAudio(false);
        await Promise.resolve();
        expect(snapshots).toHaveLength(1);

        await saveSettings({ advancedView: true });

        await waitFor(() => {
            expect(snapshots).toHaveLength(2);
        });
        expect(snapshots[1]).toEqual({
            toasterEnabled: CONFIG.DEFAULT_TOASTER_ENABLED,
            toasterThreshold: CONFIG.DEFAULT_TOASTER_THRESHOLD,
            cacheTTL: CONFIG.DEFAULT_CACHE_TTL,
            advancedView: true,
            hoverPreviewEnabled: false,
            trackingEnabled: CONFIG.DEFAULT_TRACKING_ENABLED,
            excludeLocalAddresses: CONFIG.DEFAULT_EXCLUDE_LOCAL_ADDRESSES,
            excludedSites: [],
        });

        unwatch();
        await saveSettings({ hoverPreviewEnabled: true, advancedView: false });
        await Promise.resolve();

        expect(snapshots).toHaveLength(2);
    });

    test("watchSettings ignores stale reads from superseded updates or after unsubscribe", async () => {
        const realGet = fakeBrowser.storage.sync.get.bind(fakeBrowser.storage.sync) as (
            ...args: unknown[]
        ) => Promise<Record<string, unknown>>;
        const gates: Array<() => void> = [];
        const getSpy = spyOn(fakeBrowser.storage.sync, "get").mockImplementation(
            async (...args: unknown[]) => {
                let release: (() => void) | undefined;
                const gate = new Promise<void>((resolve) => {
                    release = resolve;
                });
                gates.push(() => release?.());
                await gate;
                return realGet(...args);
            },
        );
        cleanups.push(() => getSpy.mockRestore());

        const snapshots: SettingsMap[] = [];
        const unwatch = watchSettings((next) => {
            snapshots.push(next);
        });
        cleanups.push(unwatch);

        await saveSettings({ hoverPreviewEnabled: false });
        const firstBatchCount = gates.length;
        expect(firstBatchCount).toBeGreaterThan(0);

        await saveSettings({ toasterEnabled: false });
        const secondBatchGates = gates.slice(firstBatchCount);
        expect(secondBatchGates.length).toBeGreaterThan(0);

        for (const release of secondBatchGates) {
            release();
        }
        await waitFor(() => {
            expect(snapshots).toHaveLength(1);
        });
        expect(snapshots[0]?.hoverPreviewEnabled).toBe(false);
        expect(snapshots[0]?.toasterEnabled).toBe(false);

        for (const release of gates.slice(0, firstBatchCount)) {
            release();
        }
        await Promise.resolve();
        expect(snapshots).toHaveLength(1);

        const beforeUnsubscribeCount = gates.length;
        await saveSettings({ advancedView: true });
        unwatch();
        for (const release of gates.slice(beforeUnsubscribeCount)) {
            release();
        }
        await Promise.resolve();
        expect(snapshots).toHaveLength(1);
    });
});
