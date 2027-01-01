import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";

import { getSiteKey, toOrigin } from "@shared/domain/domain";
import { toVideoKey } from "@shared/domain/platformUrl";
import { setTrackingEnabled } from "@shared/domain/trackingPolicy";
import {
    exportSiteUsageJson,
    getPlatformUsageTotals,
    getPlatformWatchReport,
    getScopedSiteUsage,
    getSiteDailyUsage,
    getTodayUsageSummary,
} from "@shared/domain/usage";
import {
    aggregateSitesUsage,
    buildPngExportReport,
    getUsageNumber,
    splitTraffic,
    summarizeDailyUsage,
    summarizeRangeUsage,
} from "@shared/domain/usageAggregation";
import { toDateKey } from "@shared/utils/dateUtils";
import { fakeBrowser } from "@webext-core/fake-browser";

import {
    ACTIVE_BADGE_COLOR,
    PAUSED_BADGE_COLOR,
    PAUSED_BADGE_TEXT,
    refreshUsageBadge,
} from "@/badge";
import {
    addSiteUsage,
    addVideoMetadata,
    addWatchHistory,
    clearDatabaseData,
    setAllSiteUsage,
    type SiteUsage,
} from "@/db";

import { waitFor } from "../waitFor";

function origin(url: string) {
    const parsed = toOrigin(url);
    if (!parsed) throw new Error(`Invalid test origin: ${url}`);
    return parsed;
}

function dateKey(value: string) {
    const parsed = toDateKey(value);
    if (!parsed) throw new Error(`Invalid test date key: ${value}`);
    return parsed;
}

const TODAY = dateKey("2026-05-20");

beforeEach(async () => {
    await clearDatabaseData();
});

afterEach(async () => {
    setSystemTime();
    await clearDatabaseData();
});

describe("getUsageNumber and summarizeRangeUsage", () => {
    test("sums bytes across days and computes totals and averages in one pass", () => {
        const yt = origin("https://www.youtube.com");
        const gh = origin("https://github.com");

        const usage: SiteUsage[] = [
            { day: dateKey("2026-05-31"), usage: { [yt]: 1_000, [gh]: 500 } },
            { day: dateKey("2026-05-25"), usage: { [yt]: 2_000 } },
            { day: dateKey("2026-05-24"), usage: { [yt]: 3_000 } },
            { day: dateKey("2026-05-02"), usage: { [gh]: 4_000 } },
            { day: dateKey("2026-05-01"), usage: { [gh]: 5_000 } },
        ];

        expect(getUsageNumber(undefined)).toBe(0);
        expect(getUsageNumber(usage)).toBe(15_500);
        expect(summarizeRangeUsage([], dateKey("2026-05-31"))).toEqual({
            today: { totalBytes: 0 },
            week: { totalBytes: 0 },
            month: { totalBytes: 0 },
            lifetime: { totalBytes: 0 },
        });
        expect(summarizeRangeUsage(usage, dateKey("2026-05-31"))).toEqual({
            today: { totalBytes: 1_500 },
            week: { totalBytes: 3_500, dailyAverageBytes: 3_500 / 7 },
            month: { totalBytes: 10_500, dailyAverageBytes: 10_500 / 30 },
            lifetime: { totalBytes: 15_500, dailyAverageBytes: 15_500 / 31 },
        });
    });

    test("averages over the days since the first usage when history is shorter than the window", () => {
        const yt = origin("https://www.youtube.com");
        const shortHistory: SiteUsage[] = [
            { day: dateKey("2026-05-29"), usage: { [yt]: 300 } },
            { day: dateKey("2026-05-30"), usage: { [yt]: 600 } },
            { day: dateKey("2026-05-31"), usage: { [yt]: 600 } },
        ];
        const threeDayAverage = { totalBytes: 1_500, dailyAverageBytes: 500 };
        expect(summarizeRangeUsage(shortHistory, dateKey("2026-05-31"))).toEqual({
            today: { totalBytes: 600 },
            week: threeDayAverage,
            month: threeDayAverage,
            lifetime: threeDayAverage,
        });
    });
});

describe("splitTraffic", () => {
    const yt = origin("https://www.youtube.com");
    const gh = origin("https://github.com");
    const split = (day: string, total: number, uploaded: number): SiteUsage => ({
        day: dateKey(day),
        usage: { [yt]: total },
        uploads: { [yt]: uploaded },
    });
    const unsplit = (day: string): SiteUsage => ({ day: dateKey(day), usage: { [yt]: 5_000 } });

    test("is missing until a day has both parts", () => {
        expect(splitTraffic([], TODAY)).toBeUndefined();
        expect(splitTraffic([unsplit("2026-05-01")], TODAY)).toBeUndefined();
    });

    test("adds up to the total when every day has both parts", () => {
        expect(
            splitTraffic([split("2026-05-01", 1_000, 300), split("2026-05-02", 500, 0)], TODAY),
        ).toEqual({ downloadedBytes: 1_200, uploadedBytes: 300 });
    });

    test("covers the days after the last one without uploads, and says since when", () => {
        expect(
            splitTraffic(
                [
                    split("2026-05-04", 200, 50),
                    split("2026-05-01", 9_000, 9_000),
                    unsplit("2026-05-02"),
                    split("2026-05-03", 1_000, 300),
                ],
                TODAY,
            ),
        ).toEqual({ downloadedBytes: 850, uploadedBytes: 350, since: dateKey("2026-05-03") });
    });

    test("is not hidden by an old day that a wrong clock dated in the future", () => {
        expect(
            splitTraffic([split("2026-05-19", 1_000, 300), unsplit("2027-06-01")], TODAY),
        ).toEqual({ downloadedBytes: 700, uploadedBytes: 300, since: dateKey("2026-05-19") });
    });

    test("splits each range over its own days", () => {
        const summary = summarizeRangeUsage(
            [
                split("2026-05-21", 50_000, 50_000),
                split("2026-05-20", 10, 1),
                split("2026-05-14", 200, 20),
                split("2026-05-13", 3_000, 300),
                split("2026-04-21", 40_000, 4_000),
                split("2026-04-20", 500_000, 50_000),
            ],
            TODAY,
        );
        expect(summary.today.split).toEqual({ downloadedBytes: 9, uploadedBytes: 1 });
        expect(summary.week.split).toEqual({ downloadedBytes: 189, uploadedBytes: 21 });
        expect(summary.month.split).toEqual({ downloadedBytes: 38_889, uploadedBytes: 4_321 });
        expect(summary.lifetime.split).toEqual({
            downloadedBytes: 488_889,
            uploadedBytes: 104_321,
        });
    });

    test("leaves out other sites, and days on which the site was not used", () => {
        const usage: SiteUsage[] = [
            { day: dateKey("2026-05-01"), usage: { [gh]: 5_000 } },
            {
                day: dateKey("2026-05-02"),
                usage: { [yt]: 1_000, [gh]: 700 },
                uploads: { [yt]: 10, [gh]: 600 },
            },
        ];
        expect(splitTraffic(usage, TODAY, (site) => site === yt)).toEqual({
            downloadedBytes: 990,
            uploadedBytes: 10,
        });
    });
});

describe("buildPngExportReport", () => {
    const LAST_30_DAYS_TO_DEC_17 = [
        ...Array.from({ length: 13 }, (_, i) => `2026-11-${String(18 + i).padStart(2, "0")}`),
        ...Array.from({ length: 17 }, (_, i) => `2026-12-${String(1 + i).padStart(2, "0")}`),
    ].map(dateKey);
    const DEC_17 = dateKey("2026-12-17");

    test("zero-fills the last 30 days ending today and totals them like the Month card", () => {
        const yt = origin("https://www.youtube.com");
        const gh = origin("https://github.com");
        const usage: SiteUsage[] = [
            { day: dateKey("2026-11-17"), usage: { [gh]: 9_000 } },
            { day: dateKey("2026-11-18"), usage: { [gh]: 4_000 } },
            { day: dateKey("2026-12-01"), usage: { [yt]: 6_500 } },
            { day: dateKey("2026-12-17"), usage: { [yt]: 1_000, [gh]: 500 } },
        ];

        const report = buildPngExportReport(usage, DEC_17);

        expect(report?.days.map((day) => day.date)).toEqual(LAST_30_DAYS_TO_DEC_17);
        expect(report?.days.filter((day) => day.bytes > 0)).toEqual([
            { date: dateKey("2026-11-18"), bytes: 4_000 },
            { date: dateKey("2026-12-01"), bytes: 6_500 },
            { date: dateKey("2026-12-17"), bytes: 1_500 },
        ]);
        expect(report?.totalBytes).toBe(12_000);
        expect(report?.totalBytes).toBe(summarizeRangeUsage(usage, DEC_17).month.totalBytes);
        expect(report?.dailyAverageBytes).toBe(400);
        expect(report?.busiestDay).toEqual({ date: dateKey("2026-12-01"), bytes: 6_500 });
    });

    test("averages like the Month card when history is shorter than 30 days", () => {
        const yt = origin("https://www.youtube.com");

        const report = buildPngExportReport(
            [
                { day: dateKey("2026-12-13"), usage: { [yt]: 4_000 } },
                { day: dateKey("2026-12-17"), usage: { [yt]: 1_000 } },
            ],
            DEC_17,
        );

        expect(report?.dailyAverageBytes).toBe(1_000);
    });

    test("picks the most recent day when several days tie for busiest", () => {
        const yt = origin("https://www.youtube.com");

        const report = buildPngExportReport(
            [
                { day: dateKey("2026-12-02"), usage: { [yt]: 7_000 } },
                { day: dateKey("2026-12-10"), usage: { [yt]: 7_000 } },
                { day: dateKey("2026-12-16"), usage: { [yt]: 100 } },
            ],
            DEC_17,
        );

        expect(report?.busiestDay).toEqual({ date: dateKey("2026-12-10"), bytes: 7_000 });
    });

    test("returns undefined when the last 30 days have no usage", () => {
        const yt = origin("https://www.youtube.com");

        expect(buildPngExportReport([], DEC_17)).toBeUndefined();
        expect(
            buildPngExportReport(
                [
                    { day: dateKey("2026-11-17"), usage: { [yt]: 5_000 } },
                    { day: dateKey("2026-12-17"), usage: { [yt]: 0 } },
                ],
                DEC_17,
            ),
        ).toBeUndefined();
    });
});

describe("aggregateSitesUsage and summarizeDailyUsage", () => {
    test("merges subdomains across days while keeping Google products separate and sorts descending", () => {
        const ytWww = origin("https://www.youtube.com");
        const ytMobile = origin("https://m.youtube.com");
        const drive = origin("https://drive.google.com");
        const mail = origin("https://mail.google.com");
        const github = origin("https://github.com");

        const usage: SiteUsage[] = [
            { day: dateKey("2026-05-10"), usage: { [ytWww]: 1_000, [drive]: 2_500, [mail]: 500 } },
            { day: dateKey("2026-05-11"), usage: { [ytMobile]: 3_000, [github]: 1_200 } },
        ];

        const aggregated = aggregateSitesUsage(usage);
        expect(aggregated.map(({ site, bytes }) => ({ site, bytes }))).toEqual([
            { site: getSiteKey("https://www.youtube.com"), bytes: 4_000 },
            { site: getSiteKey("https://drive.google.com"), bytes: 2_500 },
            { site: getSiteKey("https://github.com"), bytes: 1_200 },
            { site: getSiteKey("https://mail.google.com"), bytes: 500 },
        ]);

        const daily = summarizeDailyUsage(usage);
        expect(daily).toHaveLength(2);
        expect(daily[0]?.date).toBe(dateKey("2026-05-10"));
        expect(daily[0]?.usage).toBe(4_000);
        expect(daily[0]?.sites.map(({ site, bytes }) => ({ site, bytes }))).toEqual([
            { site: getSiteKey("https://drive.google.com"), bytes: 2_500 },
            { site: getSiteKey("https://www.youtube.com"), bytes: 1_000 },
            { site: getSiteKey("https://mail.google.com"), bytes: 500 },
        ]);
    });
});

describe("scoped SiteUsage queries and today summary", () => {
    test("filters SiteUsage by explicit date, rolling range, and lifetime", async () => {
        const yt = origin("https://www.youtube.com");

        await setAllSiteUsage([
            { day: dateKey("2026-04-01"), usage: { [yt]: 100 } },
            { day: dateKey("2026-05-10"), usage: { [yt]: 200 } },
            { day: dateKey("2026-05-18"), usage: { [yt]: 300 } },
            { day: dateKey("2026-05-20"), usage: { [yt]: 400 } },
        ]);

        expect((await getScopedSiteUsage(undefined, TODAY)).map((u) => u.day)).toEqual([
            dateKey("2026-04-01"),
            dateKey("2026-05-10"),
            dateKey("2026-05-18"),
            dateKey("2026-05-20"),
        ]);
        expect(
            (await getScopedSiteUsage({ type: "date", date: dateKey("2026-05-10") }, TODAY)).map(
                (u) => u.day,
            ),
        ).toEqual([dateKey("2026-05-10")]);
        expect(
            (await getScopedSiteUsage({ type: "range", range: "today" }, TODAY)).map((u) => u.day),
        ).toEqual([dateKey("2026-05-20")]);
        expect(
            (await getScopedSiteUsage({ type: "range", range: "week" }, TODAY)).map((u) => u.day),
        ).toEqual([dateKey("2026-05-18"), dateKey("2026-05-20")]);
        expect(
            (await getScopedSiteUsage({ type: "range", range: "month" }, TODAY)).map((u) => u.day),
        ).toEqual([dateKey("2026-05-10"), dateKey("2026-05-18"), dateKey("2026-05-20")]);
        expect(
            (await getScopedSiteUsage({ type: "range", range: "lifetime" }, TODAY)).map(
                (u) => u.day,
            ),
        ).toHaveLength(4);
        expect(
            (
                await getScopedSiteUsage(
                    {
                        type: "custom",
                        from: dateKey("2026-05-10"),
                        to: dateKey("2026-05-18"),
                    },
                    TODAY,
                )
            ).map((u) => u.day),
        ).toEqual([dateKey("2026-05-10"), dateKey("2026-05-18")]);
    });

    test("returns today's total and per-site bytes in a single summary query", async () => {
        setSystemTime(new Date("2026-05-20T12:00:00"));
        const ytWww = origin("https://www.youtube.com");
        const ytMobile = origin("https://m.youtube.com");
        const gh = origin("https://github.com");

        expect(await getTodayUsageSummary(getSiteKey(ytWww), TODAY)).toEqual({
            totalBytes: 0,
            siteBytes: 0,
        });

        await addSiteUsage({ [ytWww]: 1_500, [ytMobile]: 500, [gh]: 800 });

        expect(await getTodayUsageSummary(undefined, TODAY)).toEqual({
            totalBytes: 2_800,
            siteBytes: 0,
        });
        expect(await getTodayUsageSummary(getSiteKey(ytWww), TODAY)).toEqual({
            totalBytes: 2_800,
            siteBytes: 2_000,
        });
        expect(await getTodayUsageSummary(getSiteKey("https://example.com"), TODAY)).toEqual({
            totalBytes: 2_800,
            siteBytes: 0,
        });
    });

    test("computes per-site daily breakdown sorted descending and omits zero-byte days", async () => {
        const ytWww = origin("https://www.youtube.com");
        const ytMobile = origin("https://m.youtube.com");
        const gh = origin("https://github.com");

        await setAllSiteUsage([
            { day: dateKey("2026-05-01"), usage: { [gh]: 9_000 } },
            { day: dateKey("2026-05-02"), usage: { [ytWww]: 1_000, [ytMobile]: 500 } },
            { day: dateKey("2026-05-03"), usage: { [ytWww]: 4_000, [gh]: 200 } },
        ]);

        expect(await getSiteDailyUsage(getSiteKey(ytWww), TODAY)).toEqual({
            totalBytes: 5_500,
            days: [
                { day: dateKey("2026-05-03"), bytes: 4_000 },
                { day: dateKey("2026-05-02"), bytes: 1_500 },
            ],
        });
        expect(await getSiteDailyUsage(getSiteKey("https://nonexistent.example"), TODAY)).toEqual({
            totalBytes: 0,
            days: [],
        });
    });
});

describe("watch history platform totals and indexed metadata join", () => {
    test("sums watch history per platform sorted descending and joins indexed metadata", async () => {
        const ytA = toVideoKey("youtube", "dQw4w9WgXcQ");
        const ytMissing = toVideoKey("youtube", "abcdefghijk");
        const twitchLive = toVideoKey("twitch", "shroud");
        const kickVod = toVideoKey("kick", "kick-vod-42");

        setSystemTime(new Date("2026-05-10T10:00:00"));
        await addWatchHistory({ [ytA]: 5_000, [twitchLive]: 9_000 });

        setSystemTime(new Date("2026-05-12T10:00:00"));
        await addWatchHistory({ [ytA]: 2_000, [ytMissing]: 8_000, [kickVod]: 3_000 });

        await addVideoMetadata({
            type: "youtube",
            mediaId: "dQw4w9WgXcQ",
            title: "Never Gonna Give You Up",
            channelName: "Rick Astley",
            channelUrl: "https://www.youtube.com/@RickAstleyYT",
            thumbnailUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
        });
        await addVideoMetadata({
            type: "twitch",
            mediaId: "shroud",
            contentType: "live",
            title: "FPS Stream",
            channelName: "shroud",
            channelUrl: "https://www.twitch.tv/shroud",
            thumbnailUrl: "",
            url: "https://www.twitch.tv/shroud",
        });
        await addVideoMetadata({
            type: "kick",
            mediaId: "kick-vod-42",
            contentType: "vod",
            title: "Kick VOD",
            channelName: "xqc",
            channelUrl: "https://kick.com/xqc",
            thumbnailUrl: "",
            url: "",
        });

        expect(await getPlatformUsageTotals({ type: "range", range: "lifetime" }, TODAY)).toEqual([
            { platform: "youtube", bytes: 15_000 },
            { platform: "twitch", bytes: 9_000 },
            { platform: "kick", bytes: 3_000 },
        ]);

        expect(
            await getPlatformUsageTotals({ type: "date", date: dateKey("2026-05-10") }, TODAY),
        ).toEqual([
            { platform: "twitch", bytes: 9_000 },
            { platform: "youtube", bytes: 5_000 },
        ]);

        const ytRows = await getPlatformWatchReport(
            "youtube",
            {
                type: "range",
                range: "lifetime",
            },
            TODAY,
        );
        expect(ytRows).toEqual([
            {
                mediaId: "abcdefghijk",
                usage: 8_000,
                date: dateKey("2026-05-12"),
                title: undefined,
                channelName: undefined,
                channelUrl: undefined,
                thumbnailUrl: undefined,
                contentType: undefined,
                url: undefined,
            },
            {
                mediaId: "dQw4w9WgXcQ",
                usage: 5_000,
                date: dateKey("2026-05-10"),
                title: "Never Gonna Give You Up",
                channelName: "Rick Astley",
                channelUrl: "https://www.youtube.com/@RickAstleyYT",
                thumbnailUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
                contentType: undefined,
                url: undefined,
            },
            {
                mediaId: "dQw4w9WgXcQ",
                usage: 2_000,
                date: dateKey("2026-05-12"),
                title: "Never Gonna Give You Up",
                channelName: "Rick Astley",
                channelUrl: "https://www.youtube.com/@RickAstleyYT",
                thumbnailUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
                contentType: undefined,
                url: undefined,
            },
        ]);

        const twitchRows = await getPlatformWatchReport(
            "twitch",
            {
                type: "range",
                range: "lifetime",
            },
            TODAY,
        );
        expect(twitchRows).toHaveLength(1);
        expect(twitchRows[0]?.contentType).toBe("live");
        expect(twitchRows[0]?.url).toBe("https://www.twitch.tv/shroud");

        const kickRows = await getPlatformWatchReport(
            "kick",
            {
                type: "range",
                range: "lifetime",
            },
            TODAY,
        );
        expect(kickRows).toHaveLength(1);
        expect(kickRows[0]?.contentType).toBe("vod");
        expect(kickRows[0]?.url).toBeUndefined();

        expect(
            await getPlatformWatchReport(
                "kick",
                { type: "date", date: dateKey("2026-05-10") },
                TODAY,
            ),
        ).toEqual([]);

        expect(
            await getPlatformUsageTotals(
                {
                    type: "custom",
                    from: dateKey("2026-05-11"),
                    to: dateKey("2026-05-12"),
                },
                TODAY,
            ),
        ).toEqual([
            { platform: "youtube", bytes: 10_000 },
            { platform: "kick", bytes: 3_000 },
        ]);
    });
});

describe("exportSiteUsageJson", () => {
    test("returns undefined when database is empty and exports every stored day", async () => {
        expect(await exportSiteUsageJson()).toBeUndefined();

        const yt = origin("https://www.youtube.com");
        const drive = origin("https://drive.google.com");
        const seeded: SiteUsage[] = [
            { day: dateKey("2026-05-01"), usage: { [yt]: 12_000, [drive]: 4_500 } },
            { day: dateKey("2026-05-02"), usage: { [yt]: 8_000 }, uploads: {} },
            {
                day: dateKey("2026-05-03"),
                usage: { [yt]: 9_000, [drive]: 700 },
                uploads: { [drive]: 600 },
            },
        ];
        await setAllSiteUsage(seeded);

        expect(JSON.parse((await exportSiteUsageJson())!)).toEqual(seeded);
    });

    test("preserves opaque origins and strips non-origin paths", async () => {
        const yt = origin("https://www.youtube.com");
        const opaque = origin("data:text/plain,opaque");
        const badPathKey = "https://example.com/watch?v=1" as unknown as typeof yt;

        await setAllSiteUsage([
            {
                day: dateKey("2026-05-03"),
                usage: { [yt]: 2_000, [opaque]: 512, [badPathKey]: 9_999 },
            },
        ]);

        expect(JSON.parse((await exportSiteUsageJson())!)).toEqual([
            { day: dateKey("2026-05-03"), usage: { [yt]: 2_000, [opaque]: 512 } },
        ]);
    });
});

describe("refreshUsageBadge", () => {
    test("shows OFF badge on amber when paused and restores active usage badge on resume", async () => {
        setSystemTime(new Date("2026-05-20T12:00:00"));
        await addSiteUsage({ [origin("https://www.youtube.com")]: 2_500_000 });
        const badgeColorSpy = spyOn(chrome.action, "setBadgeBackgroundColor");

        try {
            await setTrackingEnabled(false);
            await refreshUsageBadge();
            expect(await fakeBrowser.action.getBadgeText({})).toBe(PAUSED_BADGE_TEXT);
            expect(badgeColorSpy).toHaveBeenLastCalledWith({
                tabId: undefined,
                color: PAUSED_BADGE_COLOR,
            });

            await setTrackingEnabled(true);
            await refreshUsageBadge();
            expect(await fakeBrowser.action.getBadgeText({})).toBe("3M");
            expect(badgeColorSpy).toHaveBeenLastCalledWith({
                tabId: undefined,
                color: ACTIVE_BADGE_COLOR,
            });
        } finally {
            badgeColorSpy.mockRestore();
        }
    });

    test("a refresh asked for during a failing one still runs", async () => {
        const failure = Promise.withResolvers<void>();
        const badgeTextSpy = spyOn(chrome.action, "setBadgeText").mockImplementationOnce(
            () => failure.promise,
        );
        try {
            const failing = refreshUsageBadge();
            await waitFor(() => {
                expect(badgeTextSpy).toHaveBeenCalledTimes(1);
            });
            await addSiteUsage({ [origin("https://www.youtube.com")]: 2_500_000 });
            const queued = refreshUsageBadge();
            failure.reject(new Error("badge unavailable"));
            await Promise.allSettled([failing, queued]);

            expect(await fakeBrowser.action.getBadgeText({})).toBe("3M");
        } finally {
            badgeTextSpy.mockRestore();
        }
    });
});
