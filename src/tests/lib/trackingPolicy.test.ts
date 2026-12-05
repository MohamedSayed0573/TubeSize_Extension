import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";

import {
    DEFAULT_TRACKING_POLICY,
    findMatchingExclusion,
    getSuggestedExclusionRule,
    getTrackingPolicy,
    isUrlTracked,
    matchesExcludedSite,
    parseExcludedSite,
    sanitizeExcludedSites,
    saveTrackingPolicy,
    type TrackingPolicy,
    watchTrackingPolicy,
} from "@lib/trackingPolicy";
import { waitFor } from "@testing-library/dom";
import { fakeBrowser } from "@webext-core/fake-browser";

import { createBackgroundTrackingPolicy } from "@/entrypoints/background/usage/trackingPolicy";

describe("parseExcludedSite and sanitizeExcludedSites", () => {
    test("normalizes domains, wildcards, and http/https URLs and rejects invalid or non-domain inputs", () => {
        expect(parseExcludedSite("  Example.COM  ")).toBe("example.com");
        expect(parseExcludedSite("drive.google.com.")).toBe("drive.google.com");
        expect(parseExcludedSite("*.example.com")).toBe("example.com");
        expect(parseExcludedSite("https://www.example.com/path?a=1")).toBe("www.example.com");

        for (const invalid of [
            "",
            "example .com",
            ".example.com",
            "localhost",
            "192.168.1.1",
            "example.com/path",
            "ftp://example.com",
            "chrome://extensions",
        ]) {
            expect(parseExcludedSite(invalid), invalid).toBeUndefined();
        }
    });

    test("sanitizes, normalizes, and deduplicates excluded site lists", () => {
        expect(sanitizeExcludedSites(null)).toEqual([]);
        expect(
            sanitizeExcludedSites([
                "*.Example.COM",
                42,
                "bad host",
                "https://example.com/page",
                "drive.google.com.",
            ]),
        ).toEqual(["example.com", "drive.google.com"]);
    });
});

describe("tracking policy storage", () => {
    const cleanups: Array<() => void> = [];

    afterEach(() => {
        while (cleanups.length > 0) cleanups.pop()?.();
    });

    test("returns defaults, persists sanitized updates, and notifies watchers", async () => {
        expect(await getTrackingPolicy()).toEqual(DEFAULT_TRACKING_POLICY);

        const snapshots: TrackingPolicy[] = [];
        cleanups.push(watchTrackingPolicy((next) => snapshots.push(next)));

        await saveTrackingPolicy({
            trackingEnabled: false,
            excludedSites: ["example.com", "drive.google.com", "example.com"],
        });

        const expected: TrackingPolicy = {
            trackingEnabled: false,
            excludedSites: ["example.com", "drive.google.com"],
        };
        expect(await getTrackingPolicy()).toEqual(expected);
        await waitFor(() => {
            expect(snapshots.at(-1)).toEqual(expected);
        });

        await fakeBrowser.storage.sync.set({
            excludedSites: ["*.Test.ORG", "bad host", 123, "test.org"],
        });
        expect((await getTrackingPolicy()).excludedSites).toEqual(["test.org"]);
    });
});

describe("matching and suggestions", () => {
    test("matches exact domains and subdomains and evaluates pause and exclusion state", () => {
        expect(matchesExcludedSite("sub.example.com.", "example.com")).toBe(true);
        expect(matchesExcludedSite("notexample.com", "example.com")).toBe(false);

        const policy: TrackingPolicy = {
            trackingEnabled: true,
            excludedSites: ["example.com", "sub.example.com"],
        };
        expect(findMatchingExclusion("https://sub.example.com/page", policy.excludedSites)).toBe(
            "example.com",
        );
        expect(isUrlTracked(policy, "https://sub.example.com/page")).toBe(false);
        expect(isUrlTracked(policy, "https://github.com/tubesize")).toBe(true);
        expect(isUrlTracked({ ...policy, trackingEnabled: false }, "https://github.com")).toBe(
            false,
        );
    });

    test("suggests domain exclusion rules for http/https domain tabs only", () => {
        expect(getSuggestedExclusionRule("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe(
            "youtube.com",
        );
        expect(getSuggestedExclusionRule("https://drive.google.com/drive")).toBe(
            "drive.google.com",
        );
        expect(getSuggestedExclusionRule("chrome://extensions/")).toBeUndefined();
        expect(getSuggestedExclusionRule(undefined)).toBeUndefined();
    });
});

describe("createBackgroundTrackingPolicy", () => {
    const cleanups: Array<() => void> = [];

    afterEach(() => {
        while (cleanups.length > 0) cleanups.pop()?.();
    });

    test("hydrates once, prefers live updates over stale hydration, and flushes/refreshes on toggle", async () => {
        let resolveLoad!: (policy: TrackingPolicy) => void;
        const loadPolicy = jest.fn(
            () =>
                new Promise<TrackingPolicy>((resolve) => {
                    resolveLoad = resolve;
                }),
        );
        let listener: ((policy: TrackingPolicy) => void) | undefined;
        const unsubscribe = jest.fn(() => {
            listener = undefined;
        });
        const onPause = jest.fn(async () => {});
        const refreshBadge = jest.fn(async () => {});

        const policy = createBackgroundTrackingPolicy({
            loadPolicy,
            subscribePolicy: (cb) => {
                listener = cb;
                return unsubscribe;
            },
            onPause,
            refreshBadge,
        });
        const stop = policy.start();
        cleanups.push(stop);

        const pending = policy.ensureLoaded();
        listener?.({ trackingEnabled: false, excludedSites: ["example.com"] });
        expect(policy.isTracked("https://github.com")).toBe(false);

        resolveLoad({ trackingEnabled: true, excludedSites: [] });
        expect(await pending).toEqual({ trackingEnabled: false, excludedSites: ["example.com"] });

        listener?.({ trackingEnabled: true, excludedSites: ["example.com"] });
        listener?.({ trackingEnabled: true, excludedSites: [] });
        await waitFor(() => {
            expect(onPause).toHaveBeenCalledTimes(1);
            expect(refreshBadge).toHaveBeenCalledTimes(2);
        });

        stop();
        expect(unsubscribe).toHaveBeenCalledTimes(1);
    });

    test("falls back to DEFAULT_TRACKING_POLICY when initial load fails", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        const policy = createBackgroundTrackingPolicy({
            loadPolicy: async () => {
                throw new Error("sync storage unavailable");
            },
            subscribePolicy: () => () => {},
        });
        cleanups.push(policy.start());

        expect(await policy.ensureLoaded()).toEqual(DEFAULT_TRACKING_POLICY);
        expect(consoleErrorSpy).toHaveBeenCalled();
    });
});
