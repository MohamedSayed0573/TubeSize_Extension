import { afterEach, describe, expect, jest, test } from "bun:test";

import {
    findMatchingExclusion,
    getSuggestedExclusionRule,
    getTrackingPolicy,
    isUrlTracked,
    parseExcludedSite,
    saveTrackingPolicy,
    type TrackingPolicy,
    watchTrackingPolicy,
} from "@lib/trackingPolicy";
import { waitFor } from "@testing-library/dom";

import { createBackgroundTrackingPolicy } from "@/entrypoints/background/usage/trackingPolicy";

describe("trackingPolicy", () => {
    const cleanups: Array<() => void> = [];

    afterEach(() => {
        while (cleanups.length > 0) cleanups.pop()?.();
    });

    test("parses domains, rejects non-domains, matches subdomains, and suggests rules", () => {
        expect(parseExcludedSite("  *.Example.COM  ")).toBe("example.com");
        expect(parseExcludedSite("https://drive.google.com/drive")).toBe("drive.google.com");

        for (const invalid of [
            "",
            ".example.com",
            "localhost",
            "192.168.1.1",
            "ftp://example.com",
        ]) {
            expect(parseExcludedSite(invalid), invalid).toBeUndefined();
        }

        const policy: TrackingPolicy = { trackingEnabled: true, excludedSites: ["example.com"] };
        expect(findMatchingExclusion("https://sub.example.com/page", policy.excludedSites)).toBe(
            "example.com",
        );
        expect(isUrlTracked(policy, "https://notexample.com")).toBe(true);
        expect(isUrlTracked({ ...policy, trackingEnabled: false }, "https://github.com")).toBe(
            false,
        );

        expect(getSuggestedExclusionRule("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe(
            "youtube.com",
        );
        expect(getSuggestedExclusionRule("chrome://extensions/")).toBeUndefined();
    });

    test("persists sanitized policy updates and notifies watchers", async () => {
        const snapshots: TrackingPolicy[] = [];
        cleanups.push(watchTrackingPolicy((next) => snapshots.push(next)));

        await saveTrackingPolicy({
            trackingEnabled: false,
            excludedSites: ["*.Example.COM", "bad host", "example.com"],
        });

        const expected = { trackingEnabled: false, excludedSites: ["example.com"] };
        expect(await getTrackingPolicy()).toEqual(expected);
        await waitFor(() => {
            expect(snapshots.at(-1)).toEqual(expected);
        });
    });

    test("background policy prefers live updates over stale hydration and triggers pause/badge callbacks", async () => {
        let resolveLoad!: (policy: TrackingPolicy) => void;
        let listener: ((policy: TrackingPolicy) => void) | undefined;
        const onPause = jest.fn(async () => {});
        const refreshBadge = jest.fn(async () => {});

        const policy = createBackgroundTrackingPolicy({
            loadPolicy: () => new Promise<TrackingPolicy>((r) => (resolveLoad = r)),
            subscribePolicy: (cb) => {
                listener = cb;
                return () => {
                    listener = undefined;
                };
            },
            onPause,
            refreshBadge,
        });
        cleanups.push(policy.start());

        const pending = policy.ensureLoaded();
        listener?.({ trackingEnabled: false, excludedSites: ["example.com"] });
        resolveLoad({ trackingEnabled: true, excludedSites: [] });
        expect(await pending).toEqual({ trackingEnabled: false, excludedSites: ["example.com"] });

        listener?.({ trackingEnabled: true, excludedSites: [] });
        await waitFor(() => {
            expect(onPause).toHaveBeenCalledTimes(1);
            expect(refreshBadge).toHaveBeenCalledTimes(2);
        });
    });
});
