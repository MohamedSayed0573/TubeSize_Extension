import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";

import CONFIG from "@lib/constants";
import {
    DEFAULT_TRACKING_POLICY,
    evaluateTrackingPolicy,
    getSuggestedExclusionRule,
    getTrackingPolicy,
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

describe("parseExcludedSite", () => {
    test("normalizes domains, subdomains, wildcards, and http/https URLs", () => {
        expect(parseExcludedSite("  Example.COM  ")).toBe("example.com");
        expect(parseExcludedSite("drive.google.com.")).toBe("drive.google.com");
        expect(parseExcludedSite("*.example.com")).toBe("example.com");
        expect(parseExcludedSite("https://www.example.com/path?a=1#frag")).toBe("www.example.com");
        expect(parseExcludedSite("http://sub.example.org:8080/app")).toBe("sub.example.org");
        expect(parseExcludedSite("example.com:8080")).toBe("example.com");
    });

    test("rejects IPs, CIDRs, single-label hosts, malformed, and unsafe inputs", () => {
        const invalidInputs = [
            "",
            "   ",
            "example .com",
            "a.*.com",
            "*example.com",
            "*.192.168.1.1",
            "example..com",
            ".example.com",
            "-example.com",
            "example-.com",
            "localhost",
            "my-nas",
            "http://localhost:3000/app",
            "127.0.0.1",
            "192.168.1.50",
            "192.168.1.55/24",
            "192.168.1.10:8080",
            "http://127.0.0.1:8080/",
            "http://1.2.3/",
            "http://01.2.3.4/",
            "999.999.999.999",
            "::1",
            "[::1]",
            "[::1]:8080",
            "http://[::1]:8080/",
            "12345",
            "foo.123",
            "example.com/24",
            "ftp://example.com/file",
            "chrome://extensions",
            "javascript:alert(1)",
        ];

        for (const input of invalidInputs) {
            expect(parseExcludedSite(input), `expected invalid: ${input}`).toBeUndefined();
        }
    });
});

describe("sanitizeExcludedSites", () => {
    test("validates, normalizes, deduplicates preserving order, and caps at MAX_EXCLUDED_SITES", () => {
        expect(sanitizeExcludedSites(null)).toEqual([]);
        expect(sanitizeExcludedSites("example.com")).toEqual([]);
        expect(
            sanitizeExcludedSites([
                "*.Example.COM",
                42,
                "invalid host",
                "192.168.1.1",
                "https://example.com/page",
                "drive.google.com.",
                "[::1]:8080",
            ]),
        ).toEqual(["example.com", "drive.google.com"]);

        const many = Array.from({ length: CONFIG.MAX_EXCLUDED_SITES + 25 }, (_, i) => `s${i}.test`);
        const capped = sanitizeExcludedSites(many);
        expect(capped).toHaveLength(CONFIG.MAX_EXCLUDED_SITES);
        expect(capped[0]).toBe("s0.test");
        expect(capped[CONFIG.MAX_EXCLUDED_SITES - 1]).toBe(
            `s${CONFIG.MAX_EXCLUDED_SITES - 1}.test`,
        );
    });
});

describe("tracking policy storage", () => {
    const cleanups: Array<() => void> = [];

    afterEach(() => {
        while (cleanups.length > 0) cleanups.pop()?.();
    });

    test("returns defaults, persists partial updates, sanitizes storage, and notifies watchers", async () => {
        expect(await getTrackingPolicy()).toEqual(DEFAULT_TRACKING_POLICY);

        const snapshots: TrackingPolicy[] = [];
        cleanups.push(
            watchTrackingPolicy((next) => {
                snapshots.push(next);
            }),
        );

        await saveTrackingPolicy({
            trackingEnabled: false,
            excludedSites: ["example.com", "drive.google.com", "example.com"],
        });

        expect(await getTrackingPolicy()).toEqual({
            trackingEnabled: false,
            excludedSites: ["example.com", "drive.google.com"],
        });

        await waitFor(() => {
            expect(snapshots.at(-1)).toEqual({
                trackingEnabled: false,
                excludedSites: ["example.com", "drive.google.com"],
            });
        });

        await fakeBrowser.storage.sync.set({
            excludedSites: ["*.Test.ORG", "bad host", 123, "test.org"],
        });
        expect((await getTrackingPolicy()).excludedSites).toEqual(["test.org"]);
    });
});

describe("matchesExcludedSite", () => {
    test("matches exact domains and subdomains without false suffix matches", () => {
        expect(matchesExcludedSite("example.com", "example.com")).toBe(true);
        expect(matchesExcludedSite("sub.example.com", "example.com")).toBe(true);
        expect(matchesExcludedSite("SUB.EXAMPLE.COM.", "example.com")).toBe(true);
        expect(matchesExcludedSite("notexample.com", "example.com")).toBe(false);
        expect(matchesExcludedSite("example.com", "sub.example.com")).toBe(false);
    });
});

describe("evaluateTrackingPolicy and getSuggestedExclusionRule", () => {
    test("evaluates pause, ordered domain exclusions, and non-host URLs", () => {
        const pausedPolicy: TrackingPolicy = {
            trackingEnabled: false,
            excludedSites: ["example.com"],
        };
        expect(evaluateTrackingPolicy(pausedPolicy, "https://example.com")).toEqual({
            status: "paused",
        });

        const policy: TrackingPolicy = {
            trackingEnabled: true,
            excludedSites: ["example.com", "sub.example.com"],
        };

        expect(evaluateTrackingPolicy(policy, "https://sub.example.com/page")).toEqual({
            status: "excluded",
            rule: "example.com",
        });
        expect(evaluateTrackingPolicy(policy, "https://github.com/tubesize")).toEqual({
            status: "track",
        });
        expect(evaluateTrackingPolicy(policy, "http://127.0.0.1:3000/app")).toEqual({
            status: "track",
        });
        expect(evaluateTrackingPolicy(policy, "about:blank")).toEqual({ status: "track" });
        expect(evaluateTrackingPolicy(policy, "data:text/plain,hello")).toEqual({
            status: "track",
        });
    });

    test("suggests clean domain exclusion rules for http/https domain tabs only", () => {
        expect(getSuggestedExclusionRule("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe(
            "youtube.com",
        );
        expect(getSuggestedExclusionRule("https://drive.google.com/drive/my-drive")).toBe(
            "drive.google.com",
        );
        expect(getSuggestedExclusionRule("http://localhost:3000/app")).toBeUndefined();
        expect(getSuggestedExclusionRule("http://192.168.1.10:8080/status")).toBeUndefined();
        expect(getSuggestedExclusionRule("http://[::1]:8080/")).toBeUndefined();
        expect(getSuggestedExclusionRule("chrome://extensions/")).toBeUndefined();
        expect(getSuggestedExclusionRule("about:blank")).toBeUndefined();
        expect(getSuggestedExclusionRule(undefined)).toBeUndefined();
    });
});

describe("createBackgroundTrackingPolicy", () => {
    const cleanups: Array<() => void> = [];

    afterEach(() => {
        while (cleanups.length > 0) cleanups.pop()?.();
    });

    test("hydrates once, serves ensureLoaded, reacts to live updates, and ignores stale hydration", async () => {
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
        const onTrackingEnabledChange = jest.fn();

        const policy = createBackgroundTrackingPolicy({
            loadPolicy,
            subscribePolicy: (cb) => {
                listener = cb;
                return unsubscribe;
            },
            onTrackingEnabledChange,
        });
        cleanups.push(() => policy.dispose());

        expect(loadPolicy).toHaveBeenCalledTimes(1);
        expect(policy.current).toEqual(DEFAULT_TRACKING_POLICY);

        const waitA = policy.ensureLoaded();
        const waitB = policy.ensureLoaded();

        listener?.({
            trackingEnabled: false,
            excludedSites: ["example.com"],
        });
        expect(onTrackingEnabledChange).toHaveBeenCalledWith(false);
        expect(policy.evaluate("https://github.com")).toEqual({ status: "paused" });

        resolveLoad({ trackingEnabled: true, excludedSites: [] });
        const [loadedA, loadedB] = await Promise.all([waitA, waitB]);
        expect(loadedA.trackingEnabled).toBe(false);
        expect(loadedB.excludedSites).toEqual(["example.com"]);
        expect(policy.current.trackingEnabled).toBe(false);

        listener?.({
            trackingEnabled: true,
            excludedSites: ["example.com"],
        });
        expect(onTrackingEnabledChange).toHaveBeenCalledTimes(2);
        expect(onTrackingEnabledChange).toHaveBeenLastCalledWith(true);

        listener?.({
            trackingEnabled: true,
            excludedSites: [],
        });
        expect(onTrackingEnabledChange).toHaveBeenCalledTimes(2);

        policy.dispose();
        expect(unsubscribe).toHaveBeenCalledTimes(1);
    });

    test("falls back safely to DEFAULT_TRACKING_POLICY on load error without rejecting ensureLoaded", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        const policy = createBackgroundTrackingPolicy({
            loadPolicy: async () => {
                throw new Error("sync storage unavailable");
            },
            subscribePolicy: () => () => {},
        });
        cleanups.push(() => policy.dispose());

        const loaded = await policy.ensureLoaded();
        expect(loaded).toEqual(DEFAULT_TRACKING_POLICY);
        expect(await policy.ensureLoaded()).toEqual(DEFAULT_TRACKING_POLICY);
        expect(consoleErrorSpy).toHaveBeenCalledWith(
            "Failed to load tracking policy:",
            expect.any(Error),
        );
    });
});
