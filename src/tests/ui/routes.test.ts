import { describe, expect, spyOn, test } from "bun:test";

import { getSiteKey } from "@shared/domain/domain";
import { chromeNavigate, faviconURL, originFaviconURL } from "@shared/extension/browser";
import {
    buildDatePath,
    buildExtensionPagePath,
    buildPlatformPath,
    buildRangePath,
    buildScopePath,
    buildSitePath,
    DASHBOARD_ROUTES,
    formatScopeParam,
    parseScopeParam,
    parseScopeSearch,
    POPUP_ROUTES,
    withScopeSearch,
} from "@shared/extension/routes";
import { toDateKey } from "@shared/utils/dateUtils";

function requireDateKey(value: string) {
    const key = toDateKey(value);
    if (!key) throw new Error(`Expected valid DateKey: ${value}`);
    return key;
}

describe("parseScopeParam", () => {
    test("parses all named usage ranges", () => {
        expect(parseScopeParam("today")).toEqual({ type: "range", range: "today" });
        expect(parseScopeParam("week")).toEqual({ type: "range", range: "week" });
        expect(parseScopeParam("month")).toEqual({ type: "range", range: "month" });
        expect(parseScopeParam("lifetime")).toEqual({ type: "range", range: "lifetime" });
    });

    test("parses valid calendar DateKey strings", () => {
        const date = requireDateKey("2026-02-28");
        expect(parseScopeParam("2026-02-28")).toEqual({ type: "date", date });
    });

    test("parses valid custom date ranges and rejects inverted or malformed ranges", () => {
        const from = requireDateKey("2026-05-01");
        const to = requireDateKey("2026-05-14");
        expect(parseScopeParam("2026-05-01..2026-05-14")).toEqual({ type: "custom", from, to });
        expect(parseScopeParam("2026-05-01..2026-05-01")).toEqual({
            type: "custom",
            from,
            to: from,
        });
        expect(parseScopeParam("2026-05-14..2026-05-01")).toBeUndefined();
        expect(parseScopeParam("2026-02-30..2026-03-01")).toBeUndefined();
        expect(parseScopeParam("2026-05-01..2026-05-05..2026-05-10")).toBeUndefined();
    });

    test("formatScopeParam round-trips every scope type through parseScopeParam", () => {
        const scopes = [
            { type: "range", range: "week" },
            { type: "date", date: requireDateKey("2026-05-15") },
            {
                type: "custom",
                from: requireDateKey("2026-05-01"),
                to: requireDateKey("2026-05-15"),
            },
        ] as const;
        for (const scope of scopes) {
            expect(parseScopeParam(formatScopeParam(scope))).toEqual(scope);
        }
    });

    test("rejects missing, malformed, and rolled-over dates", () => {
        expect(parseScopeParam(undefined)).toBeUndefined();
        expect(parseScopeParam("")).toBeUndefined();
        expect(parseScopeParam("not-a-date")).toBeUndefined();
        expect(parseScopeParam("2026-02-30")).toBeUndefined();
        expect(parseScopeParam("daily")).toBeUndefined();
    });
});

describe("parseScopeSearch", () => {
    test("prefers a valid date param over custom from/to and range", () => {
        const date = requireDateKey("2026-05-15");
        expect(
            parseScopeSearch(
                new URLSearchParams("date=2026-05-15&from=2026-05-01&to=2026-05-10&range=week"),
            ),
        ).toEqual({ type: "date", date });
    });

    test("parses valid custom from/to params and falls back when inverted or invalid", () => {
        const from = requireDateKey("2026-05-01");
        const to = requireDateKey("2026-05-14");
        expect(parseScopeSearch(new URLSearchParams("from=2026-05-01&to=2026-05-14"))).toEqual({
            type: "custom",
            from,
            to,
        });
        expect(
            parseScopeSearch(new URLSearchParams("from=2026-05-14&to=2026-05-01&range=week")),
        ).toEqual({ type: "range", range: "week" });
        expect(
            parseScopeSearch(new URLSearchParams("from=2026-02-30&to=2026-03-01&range=month")),
        ).toEqual({ type: "range", range: "month" });
    });

    test("withScopeSearch swaps scope keys and keeps other params", () => {
        const params = new URLSearchParams("q=lofi&date=2026-05-15&sort=newest");
        const custom = {
            type: "custom",
            from: requireDateKey("2026-05-01"),
            to: requireDateKey("2026-05-10"),
        } as const;
        expect(withScopeSearch(params, custom).toString()).toBe(
            "q=lofi&sort=newest&from=2026-05-01&to=2026-05-10",
        );
        expect(withScopeSearch(params, { type: "range", range: "week" }).toString()).toBe(
            "q=lofi&sort=newest&range=week",
        );
    });

    test("falls back to range when date is missing or invalid", () => {
        expect(parseScopeSearch(new URLSearchParams("range=month"))).toEqual({
            type: "range",
            range: "month",
        });
        expect(parseScopeSearch(new URLSearchParams("date=2026-02-30&range=today"))).toEqual({
            type: "range",
            range: "today",
        });
    });

    test("defaults to lifetime when neither date nor range is valid", () => {
        expect(parseScopeSearch(new URLSearchParams())).toEqual({
            type: "range",
            range: "lifetime",
        });
        expect(parseScopeSearch(new URLSearchParams("range=invalid"))).toEqual({
            type: "range",
            range: "lifetime",
        });
    });
});

describe("typed route builders", () => {
    test("builds dashboard range, date, site, and platform paths", () => {
        const date = requireDateKey("2026-05-15");

        expect(buildRangePath("today")).toBe("/today");
        expect(buildRangePath("lifetime")).toBe("/lifetime");
        expect(buildDatePath(date)).toBe("/2026-05-15");
        expect(
            buildScopePath({ type: "custom", from: requireDateKey("2026-05-01"), to: date }),
        ).toBe("/2026-05-01..2026-05-15");
        expect(buildSitePath(getSiteKey("https://drive.google.com"))).toBe(
            "/site/drive.google.com",
        );
        expect(buildSitePath(getSiteKey("http://127.0.0.1:4123"))).toBe(
            "/site/http%3A%2F%2F127.0.0.1%3A4123",
        );
        expect(buildPlatformPath("youtube", { type: "range", range: "week" })).toBe(
            "/platform/youtube?range=week",
        );
        expect(buildPlatformPath("twitch", { type: "date", date })).toBe(
            "/platform/twitch?date=2026-05-15",
        );
        expect(
            buildPlatformPath("kick", {
                type: "custom",
                from: requireDateKey("2026-05-01"),
                to: date,
            }),
        ).toBe("/platform/kick?from=2026-05-01&to=2026-05-15");
    });

    test("builds relative extension page paths for dashboard and popup targets", () => {
        expect(buildExtensionPagePath({ page: "dashboard" })).toBe(
            `dashboard.html#${DASHBOARD_ROUTES.daily}`,
        );
        expect(buildExtensionPagePath({ page: "dashboard", path: buildRangePath("today") })).toBe(
            "dashboard.html#/today",
        );
        expect(buildExtensionPagePath({ page: "popup" })).toBe(`popup.html#${POPUP_ROUTES.home}`);
        expect(buildExtensionPagePath({ page: "popup", path: POPUP_ROUTES.settings })).toBe(
            "popup.html#/settings",
        );
    });
});

describe("browser helpers", () => {
    test("chromeNavigate creates a tab with the resolved extension URL", () => {
        const createdUrls: Array<string | undefined> = [];
        const createSpy = spyOn(chrome.tabs, "create").mockImplementation(
            (props: chrome.tabs.CreateProperties) => {
                createdUrls.push(props.url);
                return Promise.resolve({} as chrome.tabs.Tab);
            },
        );
        const getUrlSpy = spyOn(chrome.runtime, "getURL").mockImplementation(
            (path) => `chrome-extension://test-id/${path}`,
        );

        try {
            chromeNavigate(undefined);
            expect(createdUrls).toEqual([]);

            chromeNavigate({ page: "dashboard" });
            chromeNavigate({ page: "dashboard", path: buildRangePath("today") });
            expect(createdUrls).toEqual([
                "chrome-extension://test-id/dashboard.html#/daily",
                "chrome-extension://test-id/dashboard.html#/today",
            ]);
        } finally {
            createSpy.mockRestore();
            getUrlSpy.mockRestore();
        }
    });

    test("faviconURL and originFaviconURL handle valid and invalid inputs", () => {
        const getUrlSpy = spyOn(chrome.runtime, "getURL").mockImplementation(
            (path) => `chrome-extension://test-id${path}`,
        );

        try {
            expect(faviconURL(undefined)).toBeUndefined();
            expect(faviconURL("https://www.youtube.com")).toBe(
                "chrome-extension://test-id/_favicon/?pageUrl=https%3A%2F%2Fwww.youtube.com&size=32",
            );
            expect(originFaviconURL("https://www.youtube.com")).toBe(
                "https://www.youtube.com/favicon.ico",
            );
            expect(originFaviconURL("chrome://extensions")).toBeUndefined();
            expect(originFaviconURL("not-a-url")).toBeUndefined();
            expect(originFaviconURL(undefined)).toBeUndefined();
        } finally {
            getUrlSpy.mockRestore();
        }
    });
});
