import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";

import type { SettingsMap } from "@app-types/types";
import CONFIG from "@lib/constants";
import {
    DEFAULT_TRACKING_POLICY,
    evaluateTrackingPolicy,
    getSuggestedExclusionRule,
    isLocalAddress,
    matchesExcludedSite,
    parseExcludedSite,
    sanitizeExcludedSites,
    type TrackingPolicy,
} from "@lib/trackingPolicy";

import { createBackgroundTrackingPolicy } from "@/entrypoints/background/trackingPolicy";

function rule(raw: string) {
    const parsed = parseExcludedSite(raw);
    if (!parsed) throw new Error(`Expected valid excluded site rule: ${raw}`);
    return parsed;
}

function makeSettings(overrides: Partial<SettingsMap> = {}): SettingsMap {
    return {
        toasterEnabled: CONFIG.DEFAULT_TOASTER_ENABLED,
        toasterThreshold: CONFIG.DEFAULT_TOASTER_THRESHOLD,
        cacheTTL: CONFIG.DEFAULT_CACHE_TTL,
        advancedView: CONFIG.DEFAULT_ADVANCED_VIEW,
        hoverPreviewEnabled: CONFIG.DEFAULT_HOVER_PREVIEW_ENABLED,
        trackingEnabled: CONFIG.DEFAULT_TRACKING_ENABLED,
        excludeLocalAddresses: CONFIG.DEFAULT_EXCLUDE_LOCAL_ADDRESSES,
        excludedSites: [],
        ...overrides,
    };
}

describe("parseExcludedSite", () => {
    test("normalizes domains, subdomains, wildcards, URLs, single-label hosts, IPs, and CIDRs", () => {
        expect(parseExcludedSite("  Example.COM  ")).toBe(rule("example.com"));
        expect(parseExcludedSite("drive.google.com.")).toBe(rule("drive.google.com"));
        expect(parseExcludedSite("*.example.com")).toBe(rule("example.com"));
        expect(parseExcludedSite("https://www.example.com/path?a=1#frag")).toBe(
            rule("www.example.com"),
        );
        expect(parseExcludedSite("http://localhost:3000/app")).toBe(rule("localhost"));
        expect(parseExcludedSite("http://[::1]:8080/")).toBe(rule("::1"));
        expect(parseExcludedSite("localhost")).toBe(rule("localhost"));
        expect(parseExcludedSite("my-nas")).toBe(rule("my-nas"));
        expect(parseExcludedSite("router")).toBe(rule("router"));
        expect(parseExcludedSite("127.0.0.1")).toBe(rule("127.0.0.1"));
        expect(parseExcludedSite("192.168.1.50")).toBe(rule("192.168.1.50"));
        expect(parseExcludedSite("192.168.1.55/24")).toBe(rule("192.168.1.0/24"));
        expect(parseExcludedSite("10.20.30.40/8")).toBe(rule("10.0.0.0/8"));
        expect(parseExcludedSite("192.168.1.55/0")).toBe(rule("0.0.0.0/0"));
        expect(parseExcludedSite("192.168.1.55/32")).toBe(rule("192.168.1.55/32"));
        expect(parseExcludedSite("::1")).toBe(rule("::1"));
        expect(parseExcludedSite("FE80::1")).toBe(rule("fe80::1"));
        expect(parseExcludedSite("[::1]")).toBe(rule("::1"));
        expect(parseExcludedSite("[::1]:8080")).toBe(rule("::1"));
        expect(parseExcludedSite("2001:0db8:0000:0000:0000:0000:0000:0001")).toBe(
            rule("2001:db8::1"),
        );
        expect(parseExcludedSite("localhost:3000")).toBe(rule("localhost"));
        expect(parseExcludedSite("192.168.1.10:8080")).toBe(rule("192.168.1.10"));
    });

    test("rejects empty, malformed, out-of-range, and unsafe inputs", () => {
        const invalidInputs = [
            "",
            "   ",
            "example .com",
            "a.*.com",
            "*example.com",
            "*.192.168.1.1",
            "example..com",
            "a..b",
            ".example.com",
            "example.com..",
            "-example.com",
            "example-.com",
            "ex_ample.com",
            "999.999.999.999",
            "256.0.0.1",
            "01.2.3.4",
            "1.2.3",
            "1.2.3.4.5",
            "12345",
            "foo.123",
            "http://1.2.3/",
            "http://01.2.3.4/",
            "192.168.1.0/33",
            "192.168.1.0/-1",
            "192.168.1.0/08",
            "192.168.1.0/abc",
            "example.com/24",
            "ftp://example.com/file",
            "chrome://extensions",
            "javascript:alert(1)",
            "[::1]:99999",
            "[not-ipv6]",
            "2001:db8:::1",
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
                "https://example.com/page",
                "192.168.1.99/24",
                "192.168.1.1/24",
                "[::1]:8080",
            ]),
        ).toEqual([rule("example.com"), rule("192.168.1.0/24"), rule("::1")]);

        const many = Array.from({ length: CONFIG.MAX_EXCLUDED_SITES + 25 }, (_, i) => `s${i}.test`);
        const capped = sanitizeExcludedSites(many);
        expect(capped).toHaveLength(CONFIG.MAX_EXCLUDED_SITES);
        expect(capped[0]).toBe(rule("s0.test"));
        expect(capped[CONFIG.MAX_EXCLUDED_SITES - 1]).toBe(
            rule(`s${CONFIG.MAX_EXCLUDED_SITES - 1}.test`),
        );
    });
});

describe("isLocalAddress", () => {
    test("identifies localhost, .local, private/local IPv4 ranges, and local/mapped IPv6 addresses", () => {
        const localHosts = [
            "localhost",
            "LOCALHOST.",
            "app.localhost",
            "printer.local",
            "127.0.0.1",
            "127.255.255.254",
            "10.0.0.1",
            "10.255.255.255",
            "172.16.0.1",
            "172.31.255.254",
            "192.168.0.1",
            "192.168.1.50",
            "169.254.1.1",
            "100.64.0.1",
            "100.127.255.254",
            "0.0.0.0",
            "0.1.2.3",
            "::1",
            "[::1]",
            "::",
            "fc00::1",
            "fd12:3456:789a::1",
            "fe80::1",
            "febf::abcd",
            "::ffff:192.168.1.1",
            "::ffff:c0a8:101",
            "::ffff:127.0.0.1",
            "::ffff:7f00:1",
        ];

        for (const host of localHosts) {
            expect(isLocalAddress(host), `expected local: ${host}`).toBe(true);
        }

        const publicHosts = [
            "",
            "example.com",
            "localhost.example.com",
            "mylocal",
            "8.8.8.8",
            "1.1.1.1",
            "172.15.255.255",
            "172.32.0.0",
            "100.63.255.255",
            "100.128.0.0",
            "192.169.1.1",
            "2001:db8::1",
            "2606:4700:4700::1111",
            "fec0::1",
            "::ffff:8.8.8.8",
            "::ffff:808:808",
        ];

        for (const host of publicHosts) {
            expect(isLocalAddress(host), `expected public: ${host}`).toBe(false);
        }
    });
});

describe("matchesExcludedSite", () => {
    test("matches domains, subdomains, IPv4 literals, IPv4 CIDRs including /0, and IPv6 literals", () => {
        expect(matchesExcludedSite("example.com", rule("example.com"))).toBe(true);
        expect(matchesExcludedSite("sub.example.com", rule("example.com"))).toBe(true);
        expect(matchesExcludedSite("notexample.com", rule("example.com"))).toBe(false);

        expect(matchesExcludedSite("192.168.1.50", rule("192.168.1.50"))).toBe(true);
        expect(matchesExcludedSite("192.168.1.51", rule("192.168.1.50"))).toBe(false);

        expect(matchesExcludedSite("192.168.1.250", rule("192.168.1.0/24"))).toBe(true);
        expect(matchesExcludedSite("192.168.2.1", rule("192.168.1.0/24"))).toBe(false);
        expect(matchesExcludedSite("example.com", rule("192.168.1.0/24"))).toBe(false);

        expect(matchesExcludedSite("8.8.8.8", rule("0.0.0.0/0"))).toBe(true);
        expect(matchesExcludedSite("example.com", rule("0.0.0.0/0"))).toBe(false);

        expect(matchesExcludedSite("[::1]", rule("::1"))).toBe(true);
        expect(matchesExcludedSite("2001:0db8::1", rule("2001:db8::1"))).toBe(true);
        expect(matchesExcludedSite("2001:db8::2", rule("2001:db8::1"))).toBe(false);
    });
});

describe("evaluateTrackingPolicy and getSuggestedExclusionRule", () => {
    test("evaluates pause, local addresses, ordered site exclusions, and non-host URLs", () => {
        const pausedPolicy: TrackingPolicy = {
            trackingEnabled: false,
            excludeLocalAddresses: true,
            excludedSites: [rule("example.com")],
        };
        expect(evaluateTrackingPolicy(pausedPolicy, "https://example.com")).toEqual({
            status: "paused",
        });

        const policy: TrackingPolicy = {
            trackingEnabled: true,
            excludeLocalAddresses: true,
            excludedSites: [rule("example.com"), rule("sub.example.com"), rule("198.51.100.0/24")],
        };

        expect(evaluateTrackingPolicy(policy, "http://localhost:3000/dashboard")).toEqual({
            status: "excluded",
            reason: "local_address",
        });
        expect(evaluateTrackingPolicy(policy, "https://sub.example.com/page")).toEqual({
            status: "excluded",
            reason: "excluded_site",
            rule: rule("example.com"),
        });
        expect(evaluateTrackingPolicy(policy, "https://198.51.100.42/api")).toEqual({
            status: "excluded",
            reason: "excluded_site",
            rule: rule("198.51.100.0/24"),
        });
        expect(evaluateTrackingPolicy(policy, "https://github.com/tubesize")).toEqual({
            status: "track",
        });
        expect(evaluateTrackingPolicy(policy, "about:blank")).toEqual({ status: "track" });
        expect(evaluateTrackingPolicy(policy, "data:text/plain,hello")).toEqual({
            status: "track",
        });
    });

    test("suggests clean exclusion rules for http/https tabs only", () => {
        expect(getSuggestedExclusionRule("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe(
            rule("youtube.com"),
        );
        expect(getSuggestedExclusionRule("https://drive.google.com/drive/my-drive")).toBe(
            rule("drive.google.com"),
        );
        expect(getSuggestedExclusionRule("http://localhost:3000/app")).toBe(rule("localhost"));
        expect(getSuggestedExclusionRule("http://192.168.1.10:8080/status")).toBe(
            rule("192.168.1.10"),
        );
        expect(getSuggestedExclusionRule("http://[::1]:8080/")).toBe(rule("::1"));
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
        let resolveLoad!: (settings: SettingsMap) => void;
        const loadSettings = jest.fn(
            () =>
                new Promise<SettingsMap>((resolve) => {
                    resolveLoad = resolve;
                }),
        );
        let listener: ((settings: SettingsMap) => void) | undefined;
        const unsubscribe = jest.fn(() => {
            listener = undefined;
        });
        const onTrackingEnabledChange = jest.fn();

        const policy = createBackgroundTrackingPolicy({
            loadSettings,
            subscribeSettings: (cb) => {
                listener = cb;
                return unsubscribe;
            },
            onTrackingEnabledChange,
        });
        cleanups.push(() => policy.dispose());

        expect(loadSettings).toHaveBeenCalledTimes(1);
        expect(policy.current).toEqual(DEFAULT_TRACKING_POLICY);

        const waitA = policy.ensureLoaded();
        const waitB = policy.ensureLoaded();

        listener?.(
            makeSettings({
                trackingEnabled: false,
                excludedSites: [rule("example.com")],
            }),
        );
        expect(onTrackingEnabledChange).toHaveBeenCalledWith(false);
        expect(policy.evaluate("https://github.com")).toEqual({ status: "paused" });

        resolveLoad(makeSettings({ trackingEnabled: true }));
        const [loadedA, loadedB] = await Promise.all([waitA, waitB]);
        expect(loadedA.trackingEnabled).toBe(false);
        expect(loadedB.excludedSites).toEqual([rule("example.com")]);
        expect(policy.current.trackingEnabled).toBe(false);

        listener?.(
            makeSettings({
                trackingEnabled: true,
                excludeLocalAddresses: true,
                excludedSites: [rule("example.com")],
            }),
        );
        expect(onTrackingEnabledChange).toHaveBeenCalledTimes(2);
        expect(onTrackingEnabledChange).toHaveBeenLastCalledWith(true);

        listener?.(
            makeSettings({
                trackingEnabled: true,
                excludeLocalAddresses: false,
                excludedSites: [],
            }),
        );
        expect(onTrackingEnabledChange).toHaveBeenCalledTimes(2);

        policy.dispose();
        expect(unsubscribe).toHaveBeenCalledTimes(1);
    });

    test("falls back safely to DEFAULT_TRACKING_POLICY on load error without rejecting ensureLoaded", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        const policy = createBackgroundTrackingPolicy({
            loadSettings: async () => {
                throw new Error("sync storage unavailable");
            },
            subscribeSettings: () => () => {},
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
