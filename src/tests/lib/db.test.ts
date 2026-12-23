import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";

import { toOrigin } from "@shared/domain/domain";
import { toVideoKey } from "@shared/domain/platformUrl";
import { getDateKey, toDateKey } from "@shared/utils/dateUtils";
import { Dexie, type Table } from "dexie";

import {
    addSiteUsage,
    addVideoMetadata,
    addWatchHistory,
    clearDatabaseData,
    commitDownloadProgress,
    commitUsageBatch,
    deleteSiteUsageOrigins,
    deleteUsageDay,
    deleteWatchHistoryEntry,
    getAllSiteUsage,
    getAllWatchHistory,
    getDownloadCheckpoints,
    getSiteUsage,
    getSiteUsageByDate,
    getSiteUsageByDateRange,
    getVideoMetadataByVideoKey,
    getWatchHistoryByDate,
    getWatchHistoryByDateRange,
    setAllSiteUsage,
} from "@/db";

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

beforeEach(async () => {
    await clearDatabaseData();
});

afterEach(async () => {
    setSystemTime();
    await clearDatabaseData();
});

describe("siteUsage table", () => {
    test("returns empty results when no site usage is stored", async () => {
        expect(await getSiteUsage()).toBeUndefined();
        expect(await getAllSiteUsage()).toEqual([]);
        expect(await getSiteUsageByDate(dateKey("2026-05-01"))).toBeUndefined();
        expect(await getSiteUsageByDate([dateKey("2026-05-01")])).toEqual([]);
    });

    test("ignores empty usage objects without creating a day record", async () => {
        await addSiteUsage({});

        expect(await getAllSiteUsage()).toEqual([]);
    });

    test("merges same-day origins and preserves unrelated origins", async () => {
        setSystemTime(new Date("2026-05-10T12:00:00"));
        const day = getDateKey();
        const yt = origin("https://www.youtube.com");
        const github = origin("https://github.com");
        const twitch = origin("https://www.twitch.tv");

        await addSiteUsage({ [yt]: 1_000, [github]: 500 });
        await addSiteUsage({ [yt]: 2_500, [twitch]: 750 });

        expect(await getSiteUsage(day)).toEqual({
            day,
            usage: {
                [yt]: 3_500,
                [github]: 500,
                [twitch]: 750,
            },
        });
        expect(await getSiteUsage()).toEqual({
            day,
            usage: {
                [yt]: 3_500,
                [github]: 500,
                [twitch]: 750,
            },
        });
    });

    test("replaces all site usage records and supports single and multi-date queries", async () => {
        const day1 = dateKey("2026-05-01");
        const day2 = dateKey("2026-05-02");
        const day3 = dateKey("2026-05-03");
        const yt = origin("https://www.youtube.com");
        const example = origin("https://example.com");

        await addSiteUsage({ [example]: 999 });

        const imported = [
            { day: day1, usage: { [yt]: 1_000 } },
            { day: day2, usage: { [example]: 2_000 } },
            { day: day3, usage: { [yt]: 3_000 } },
        ];
        await setAllSiteUsage(imported);

        expect(await getAllSiteUsage()).toEqual(imported);
        expect(await getSiteUsageByDate(day2)).toEqual(imported[1]);
        expect(await getSiteUsageByDate([day1, day3])).toEqual([imported[0]!, imported[2]!]);
        expect(await getSiteUsageByDateRange(day1, day2)).toEqual([imported[0]!, imported[1]!]);
        expect(await getSiteUsageByDateRange(day2, day2)).toEqual([imported[1]!]);
        expect(await getSiteUsageByDateRange(day3, day1)).toEqual([]);
    });

    test("clamps oversized site usage values and saturates totals at MAX_SAFE_INTEGER", async () => {
        const yt = origin("https://www.youtube.com");
        const example = origin("https://example.com");

        await addSiteUsage({ [yt]: Number.NaN, [example]: Number.POSITIVE_INFINITY });
        expect(await getAllSiteUsage()).toEqual([]);

        await addSiteUsage({ [yt]: 1e308 });
        await addSiteUsage({ [yt]: 1e308 });

        const stored = (await getAllSiteUsage())[0]?.usage[yt];
        expect(stored).toBe(Number.MAX_SAFE_INTEGER);
        expect(Number.isFinite(stored)).toBe(true);
    });
});

describe("watchHistory table", () => {
    test("returns empty results when no watch history is stored", async () => {
        expect(await getAllWatchHistory()).toEqual([]);
        expect(await getWatchHistoryByDate(dateKey("2026-05-01"))).toBeUndefined();
        expect(await getWatchHistoryByDate([dateKey("2026-05-01")])).toEqual([]);
    });

    test("ignores empty watch history updates", async () => {
        await addWatchHistory({});

        expect(await getAllWatchHistory()).toEqual([]);
    });

    test("accumulates bytes per video on the same day and queries multiple days newest-first", async () => {
        const ytVideo = toVideoKey("youtube", "dQw4w9WgXcQ");
        const twitchStream = toVideoKey("twitch", "shroud");
        const kickVod = toVideoKey("kick", "vod-123");

        setSystemTime(new Date("2026-05-10T10:00:00"));
        const day1 = getDateKey();
        await addWatchHistory({ [ytVideo]: 1_000 });
        await addWatchHistory({ [ytVideo]: 500, [twitchStream]: 2_000 });

        setSystemTime(new Date("2026-05-12T10:00:00"));
        const day2 = getDateKey();
        await addWatchHistory({ [kickVod]: 4_000 });

        expect(await getWatchHistoryByDate(day1)).toEqual({
            day: day1,
            videos: { [ytVideo]: 1_500, [twitchStream]: 2_000 },
        });
        expect(await getWatchHistoryByDate(day2)).toEqual({
            day: day2,
            videos: { [kickVod]: 4_000 },
        });
        expect(await getWatchHistoryByDate([day1, day2])).toEqual([
            { day: day2, videos: { [kickVod]: 4_000 } },
            { day: day1, videos: { [ytVideo]: 1_500, [twitchStream]: 2_000 } },
        ]);
        expect(await getWatchHistoryByDateRange(day1, day2)).toEqual([
            { day: day2, videos: { [kickVod]: 4_000 } },
            { day: day1, videos: { [ytVideo]: 1_500, [twitchStream]: 2_000 } },
        ]);
        expect(await getWatchHistoryByDateRange(day2, day1)).toEqual([]);
        expect(await getAllWatchHistory()).toHaveLength(2);
    });

    test("clamps oversized watch history values and saturates totals at MAX_SAFE_INTEGER", async () => {
        const ytVideo = toVideoKey("youtube", "dQw4w9WgXcQ");

        await addWatchHistory({ [ytVideo]: Number.NaN });
        expect(await getAllWatchHistory()).toEqual([]);

        await addWatchHistory({ [ytVideo]: 1e308 });
        await addWatchHistory({ [ytVideo]: 1e308 });

        const stored = (await getAllWatchHistory())[0]?.videos[ytVideo];
        expect(stored).toBe(Number.MAX_SAFE_INTEGER);
        expect(Number.isFinite(stored)).toBe(true);
    });
});

describe("videoMetaData table", () => {
    const ytStored = {
        type: "youtube" as const,
        title: "Rick Astley",
        channelName: "RickAstleyVEVO",
        channelUrl: "https://www.youtube.com/@RickAstleyYT",
        thumbnailUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
    };
    const ytInput = {
        ...ytStored,
        mediaId: "dQw4w9WgXcQ",
    };

    const twitchStored = {
        type: "twitch" as const,
        contentType: "live" as const,
        title: "FPS Stream",
        channelName: "shroud",
        channelUrl: "https://www.twitch.tv/shroud",
        thumbnailUrl: "https://static-cdn.jtvnw.net/shroud.jpg",
        url: "https://www.twitch.tv/shroud",
    };
    const twitchInput = {
        ...twitchStored,
        mediaId: "shroud",
    };

    const kickInput = {
        type: "kick" as const,
        mediaId: "kick-vod-42",
        contentType: "vod" as const,
        title: "Kick VOD",
        channelName: "xqc",
        channelUrl: "https://kick.com/xqc",
        thumbnailUrl: "https://kick.com/thumb.jpg",
        url: "https://kick.com/xqc/videos/kick-vod-42",
    };

    test("stores, overwrites, and retrieves video metadata by VideoKey", async () => {
        const ytKey = toVideoKey("youtube", ytInput.mediaId);
        const twitchKey = toVideoKey("twitch", twitchInput.mediaId);
        const kickKey = toVideoKey("kick", kickInput.mediaId);

        expect(await getVideoMetadataByVideoKey([ytKey, twitchKey, kickKey])).toEqual([]);

        await addVideoMetadata(ytInput);
        await addVideoMetadata(twitchInput);
        await addVideoMetadata(kickInput);

        expect(await getVideoMetadataByVideoKey(ytKey)).toEqual({
            ...ytStored,
            videoKey: ytKey,
        });
        expect(await getVideoMetadataByVideoKey(twitchKey)).toEqual({
            ...twitchStored,
            videoKey: twitchKey,
        });

        await addVideoMetadata({ ...ytInput, title: "Updated Title" });
        expect((await getVideoMetadataByVideoKey(ytKey))?.title).toBe("Updated Title");

        const batch = await getVideoMetadataByVideoKey([ytKey, kickKey]);
        expect(batch).toHaveLength(2);
        expect(batch.map((item) => item.videoKey).toSorted()).toEqual([kickKey, ytKey].toSorted());
    });

    test("returns undefined for unknown video keys", async () => {
        const missingKey = toVideoKey("youtube", "missing1234");
        expect(await getVideoMetadataByVideoKey(missingKey)).toBeUndefined();
        expect(await getVideoMetadataByVideoKey([missingKey])).toEqual([]);
    });
});

function withWatchHistoryInTx<T>(
    attachHooks: (table: Table) => Array<{ mockRestore: () => void }>,
    run: (txSpy: ReturnType<typeof spyOn>) => Promise<T>,
): Promise<T> {
    const realTransaction = Dexie.prototype.transaction;
    const txSpy = spyOn(Dexie.prototype, "transaction").mockImplementation(function (
        this: Dexie,
        ...args: unknown[]
    ) {
        const tables = Array.isArray(args[1]) ? args[1] : [args[1]];
        const watchHistoryTable = tables.find(
            (table): table is Table =>
                typeof table === "object" &&
                table !== null &&
                "name" in table &&
                table.name === "watchHistory",
        );
        if (!watchHistoryTable) {
            return Reflect.apply(realTransaction, this, args);
        }

        const spies = attachHooks(watchHistoryTable);
        const txPromise = Reflect.apply(realTransaction, this, args) as Promise<unknown>;
        return txPromise.finally(() => {
            for (const spy of spies) spy.mockRestore();
        }) as ReturnType<Dexie["transaction"]>;
    } as Dexie["transaction"]);

    return run(txSpy).finally(() => {
        txSpy.mockRestore();
    });
}

describe("commitUsageBatch", () => {
    test("returns false and skips transactions for empty or invalid batches", async () => {
        const yt = origin("https://www.youtube.com");
        const github = origin("https://github.com");
        const ytVideo = toVideoKey("youtube", "dQw4w9WgXcQ");
        const txSpy = spyOn(Dexie.prototype, "transaction");

        try {
            expect(await commitUsageBatch({})).toBe(false);
            expect(await commitUsageBatch({ origins: {}, videos: {} })).toBe(false);
            expect(
                await commitUsageBatch({
                    origins: { [yt]: 0, [github]: -50 },
                    videos: { [ytVideo]: Number.NaN },
                }),
            ).toBe(false);
            expect(
                await commitUsageBatch({
                    origins: { [yt]: Number.POSITIVE_INFINITY },
                }),
            ).toBe(false);

            expect(txSpy).not.toHaveBeenCalled();
            expect(await getAllSiteUsage()).toEqual([]);
            expect(await getAllWatchHistory()).toEqual([]);
        } finally {
            txSpy.mockRestore();
        }
    });

    test("commits origins and videos atomically under a single date key even across midnight", async () => {
        const yt = origin("https://www.youtube.com");
        const ytVideo = toVideoKey("youtube", "dQw4w9WgXcQ");
        const dayBeforeMidnight = dateKey("2026-05-10");
        const dayAfterMidnight = dateKey("2026-05-11");

        setSystemTime(new Date("2026-05-10T23:59:59.999"));

        await withWatchHistoryInTx(
            (watchHistoryTable) => {
                const realGet = watchHistoryTable.get.bind(watchHistoryTable);
                return [
                    spyOn(watchHistoryTable, "get").mockImplementation((...getArgs: unknown[]) => {
                        setSystemTime(new Date("2026-05-11T00:00:00.001"));
                        return Reflect.apply(realGet, watchHistoryTable, getArgs) as ReturnType<
                            Table["get"]
                        >;
                    }),
                ];
            },
            async (txSpy) => {
                const committedSiteUsage = await commitUsageBatch({
                    origins: { [yt]: 1_200 },
                    videos: { [ytVideo]: 1_200 },
                });

                expect(committedSiteUsage).toBe(true);
                expect(txSpy).toHaveBeenCalledTimes(1);
            },
        );

        expect(await getSiteUsageByDate(dayBeforeMidnight)).toEqual({
            day: dayBeforeMidnight,
            usage: { [yt]: 1_200 },
        });
        expect(await getWatchHistoryByDate(dayBeforeMidnight)).toEqual({
            day: dayBeforeMidnight,
            videos: { [ytVideo]: 1_200 },
        });
        expect(await getSiteUsageByDate(dayAfterMidnight)).toBeUndefined();
        expect(await getWatchHistoryByDate(dayAfterMidnight)).toBeUndefined();

        const committedVideosOnly = await commitUsageBatch({
            origins: { [yt]: Number.NaN },
            videos: { [ytVideo]: 800 },
        });
        expect(committedVideosOnly).toBe(false);
        expect(await getSiteUsageByDate(dayAfterMidnight)).toBeUndefined();
        expect(await getWatchHistoryByDate(dayAfterMidnight)).toEqual({
            day: dayAfterMidnight,
            videos: { [ytVideo]: 800 },
        });
    });

    test("rolls back siteUsage and watchHistory completely when the transaction aborts", async () => {
        setSystemTime(new Date("2026-05-10T12:00:00"));
        const day = getDateKey();
        const yt = origin("https://www.youtube.com");
        const ytVideo = toVideoKey("youtube", "dQw4w9WgXcQ");

        await commitUsageBatch({
            origins: { [yt]: 1_000 },
            videos: { [ytVideo]: 1_000 },
        });

        await withWatchHistoryInTx(
            (watchHistoryTable) => [
                spyOn(watchHistoryTable, "add").mockImplementation(() => {
                    throw new Error("watchHistory abort");
                }),
                spyOn(watchHistoryTable, "put").mockImplementation(() => {
                    throw new Error("watchHistory abort");
                }),
            ],
            async () => {
                await expect(
                    commitUsageBatch({
                        origins: { [yt]: 5_000 },
                        videos: { [ytVideo]: 5_000 },
                    }),
                ).rejects.toThrow("watchHistory abort");
            },
        );

        expect(await getSiteUsageByDate(day)).toEqual({
            day,
            usage: { [yt]: 1_000 },
        });
        expect(await getWatchHistoryByDate(day)).toEqual({
            day,
            videos: { [ytVideo]: 1_000 },
        });
    });
});

describe("downloadCheckpoints table", () => {
    test("commits siteUsage and download checkpoint upserts and deletes atomically", async () => {
        const example = origin("https://example.com");

        await commitDownloadProgress({
            usage: { [example]: 12_500 },
            upserts: [
                {
                    id: 1,
                    startTime: "2026-11-25T00:00:00.000Z",
                    bytesReceived: 12_500,
                },
            ],
            deletes: [],
        });

        expect((await getAllSiteUsage())[0]?.usage).toEqual({ [example]: 12_500 });
        expect(await getDownloadCheckpoints()).toEqual([
            {
                id: 1,
                startTime: "2026-11-25T00:00:00.000Z",
                bytesReceived: 12_500,
            },
        ]);

        await commitDownloadProgress({
            usage: { [example]: 7_500 },
            upserts: [],
            deletes: [1],
        });

        expect((await getAllSiteUsage())[0]?.usage).toEqual({ [example]: 20_000 });
        expect(await getDownloadCheckpoints()).toEqual([]);
    });
});

describe("clearDatabaseData", () => {
    test("empties siteUsage, watchHistory, videoMetaData, and downloadCheckpoints together", async () => {
        const yt = origin("https://www.youtube.com");
        const ytKey = toVideoKey("youtube", "dQw4w9WgXcQ");

        await addSiteUsage({ [yt]: 10_000 });
        await addWatchHistory({ [ytKey]: 8_000 });
        await addVideoMetadata({
            type: "youtube",
            mediaId: "dQw4w9WgXcQ",
            title: "Test",
            channelName: "Channel",
            channelUrl: "https://www.youtube.com/@channel",
            thumbnailUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
        });
        await commitDownloadProgress({
            usage: {},
            upserts: [
                {
                    id: 7,
                    startTime: "2026-11-25T00:00:00.000Z",
                    bytesReceived: 4_000,
                },
            ],
            deletes: [],
        });

        await clearDatabaseData();

        expect(await getAllSiteUsage()).toEqual([]);
        expect(await getAllWatchHistory()).toEqual([]);
        expect(await getVideoMetadataByVideoKey(ytKey)).toBeUndefined();
        expect(await getDownloadCheckpoints()).toEqual([]);
    });
});

async function seedYoutubeMetadata(mediaId: string) {
    await addVideoMetadata({
        type: "youtube",
        mediaId,
        title: mediaId,
        channelName: "",
        channelUrl: "",
        thumbnailUrl: "",
    });
}

describe("granular deletion", () => {
    const yt = origin("https://www.youtube.com");
    const ytMusic = origin("https://music.youtube.com");
    const github = origin("https://github.com");
    const videoA = toVideoKey("youtube", "aaaaaaaaaaa");
    const videoB = toVideoKey("youtube", "bbbbbbbbbbb");

    async function seedTwoDays() {
        setSystemTime(new Date("2026-05-01T12:00:00"));
        await commitUsageBatch({
            origins: { [yt]: 1_000, [github]: 200 },
            videos: { [videoA]: 900, [videoB]: 50 },
        });
        setSystemTime(new Date("2026-05-02T12:00:00"));
        await commitUsageBatch({ origins: { [yt]: 3_000 }, videos: { [videoA]: 2_500 } });
        setSystemTime();
        await seedYoutubeMetadata("aaaaaaaaaaa");
        await seedYoutubeMetadata("bbbbbbbbbbb");
    }

    test("deleteSiteUsageOrigins removes matching origins on every day and drops emptied days", async () => {
        await seedTwoDays();
        await addSiteUsage({});
        setSystemTime(new Date("2026-05-01T13:00:00"));
        await addSiteUsage({ [ytMusic]: 10 });

        await deleteSiteUsageOrigins((value) => value === yt || value === ytMusic);

        expect(await getAllSiteUsage()).toEqual([
            { day: dateKey("2026-05-01"), usage: { [github]: 200 } },
        ]);
        expect(await getAllWatchHistory()).toHaveLength(2);
    });

    test("deleteUsageDay removes that day's site usage and watch history and prunes orphan metadata only", async () => {
        await seedTwoDays();

        await deleteUsageDay(dateKey("2026-05-01"));

        expect(await getAllSiteUsage()).toEqual([
            { day: dateKey("2026-05-02"), usage: { [yt]: 3_000 } },
        ]);
        expect(await getAllWatchHistory()).toEqual([
            { day: dateKey("2026-05-02"), videos: { [videoA]: 2_500 } },
        ]);
        // videoA is still watched on 2026-05-02; videoB is orphaned.
        expect(await getVideoMetadataByVideoKey(videoA)).toBeDefined();
        expect(await getVideoMetadataByVideoKey(videoB)).toBeUndefined();
    });

    test("deleteWatchHistoryEntry removes one video from one day without touching site usage", async () => {
        await seedTwoDays();
        const siteUsageBefore = await getAllSiteUsage();

        await deleteWatchHistoryEntry(dateKey("2026-05-01"), videoA);

        expect(await getWatchHistoryByDate(dateKey("2026-05-01"))).toEqual({
            day: dateKey("2026-05-01"),
            videos: { [videoB]: 50 },
        });
        expect(await getVideoMetadataByVideoKey(videoA)).toBeDefined();
        expect(await getAllSiteUsage()).toEqual(siteUsageBefore);
    });

    test("deleteWatchHistoryEntry drops an emptied day and prunes metadata once the video is gone everywhere", async () => {
        await seedTwoDays();

        await deleteWatchHistoryEntry(dateKey("2026-05-02"), videoA);
        expect(await getWatchHistoryByDate(dateKey("2026-05-02"))).toBeUndefined();
        expect(await getVideoMetadataByVideoKey(videoA)).toBeDefined();

        await deleteWatchHistoryEntry(dateKey("2026-05-01"), videoA);
        expect(await getVideoMetadataByVideoKey(videoA)).toBeUndefined();
        expect(await getVideoMetadataByVideoKey(videoB)).toBeDefined();
    });

    test("deleteWatchHistoryEntry ignores unknown days and videos", async () => {
        await seedTwoDays();
        const historyBefore = await getAllWatchHistory();

        await deleteWatchHistoryEntry(dateKey("2026-04-30"), videoA);
        await deleteWatchHistoryEntry(dateKey("2026-05-02"), videoB);

        expect(await getAllWatchHistory()).toEqual(historyBefore);
        expect(await getVideoMetadataByVideoKey(videoB)).toBeDefined();
    });
});
