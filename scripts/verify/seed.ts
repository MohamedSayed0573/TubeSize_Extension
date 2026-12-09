/* eslint-disable unicorn/consistent-function-scoping -- serialized into Playwright Worker.evaluate */
import type { Worker } from "@playwright/test";

import {
    DB_IDB_VERSION,
    DB_NAME,
    DB_STORE_NAMES,
    DB_STORES,
} from "../../src/shared/domain/dbSchema";

export type SeedMode = "full" | "heavy" | "empty";

export interface DbSnapshot {
    siteUsageDays: number;
    watchHistoryDays: number;
    videoMetaCount: number;
    latestDay: string | null;
    totalBytes: number;
    siteTotals: Record<string, number>;
    todayUsage: Record<string, number>;
    todayWatchHistory: Record<string, number>;
    videoMetaKeys: string[];
}

export async function applySeed(target: Worker, mode: SeedMode): Promise<DbSnapshot> {
    return await target.evaluate(
        async ({
            seedMode,
            dbName,
            idbVersion,
            stores,
            storeNames,
        }: {
            seedMode: SeedMode;
            dbName: string;
            idbVersion: number;
            stores: Record<string, string>;
            storeNames: readonly string[];
        }): Promise<DbSnapshot> => {
            const MB = 1_000_000;
            let s = 0x54756265;
            const rand = (min: number, max: number) => {
                s = (s + 0x6d2b79f5) | 0;
                let t = Math.imul(s ^ (s >>> 15), 1 | s);
                t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
                return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * (max - min + 1)) + min;
            };
            const dayStr = (d: Date) => new Intl.DateTimeFormat("en-CA").format(d);
            const reqDone = <T>(r: IDBRequest<T>) =>
                new Promise<T>((res, rej) => {
                    r.addEventListener("success", () => res(r.result), { once: true });
                    r.addEventListener("error", () => rej(r.error), { once: true });
                });
            const txDone = (tx: IDBTransaction) =>
                new Promise<void>((res, rej) => {
                    tx.addEventListener("complete", () => res(), { once: true });
                    tx.addEventListener("error", () => rej(tx.error), { once: true });
                    tx.addEventListener("abort", () => rej(tx.error), { once: true });
                });
            const openAt = (ver?: number) =>
                new Promise<IDBDatabase>((res, rej) => {
                    const req = ver ? indexedDB.open(dbName, ver) : indexedDB.open(dbName);
                    req.addEventListener(
                        "upgradeneeded",
                        () => {
                            const d = req.result;
                            for (const [name, keyPath] of Object.entries(stores)) {
                                if (!d.objectStoreNames.contains(name)) {
                                    d.createObjectStore(name, { keyPath });
                                }
                            }
                        },
                        { once: true },
                    );
                    req.addEventListener("success", () => res(req.result), {
                        once: true,
                    });
                    req.addEventListener("error", () => rej(req.error), { once: true });
                });

            let db = await openAt();
            if (storeNames.some((n) => !db.objectStoreNames.contains(n))) {
                const next = Math.max(db.version + 1, idbVersion);
                db.close();
                db = await openAt(next);
            }

            try {
                const clearTx = db.transaction([...storeNames], "readwrite");
                await Promise.all(storeNames.map((n) => reqDone(clearTx.objectStore(n).clear())));
                await txDone(clearTx);

                if (seedMode === "empty") {
                    return {
                        siteUsageDays: 0,
                        watchHistoryDays: 0,
                        videoMetaCount: 0,
                        latestDay: null,
                        totalBytes: 0,
                        siteTotals: {},
                        todayUsage: {},
                        todayWatchHistory: {},
                        videoMetaKeys: [],
                    };
                }

                const yt = [
                    {
                        tag: "rfscVS0vtbw",
                        title: "Learn Python - Full Course for Beginners",
                        ch: "freeCodeCamp.org",
                        url: "https://www.youtube.com/@freecodecamp",
                    },
                    {
                        tag: "w7ejDZ8SWv8",
                        title: "React in 100 Seconds",
                        ch: "Fireship",
                        url: "https://www.youtube.com/@Fireship",
                    },
                    {
                        tag: "wKBu_dEaF9E",
                        title: "تعلم البرمجة من الصفر | الدرس الأول",
                        ch: "Elzero Web School",
                        url: "https://www.youtube.com/@ElzeroWebSchool",
                    },
                ];
                const meta = [
                    ...yt.map((v) => ({
                        videoKey: `youtube:${v.tag}`,
                        type: "youtube",
                        title: v.title,
                        channelName: v.ch,
                        channelUrl: v.url,
                        thumbnailUrl: "",
                    })),
                    {
                        videoKey: "twitch:1234567890",
                        type: "twitch",
                        title: "Ranked grind to Radiant — full VOD",
                        channelName: "shroud",
                        channelUrl: "https://www.twitch.tv/shroud",
                        thumbnailUrl: "",
                        contentType: "vod",
                        url: "https://www.twitch.tv/videos/1234567890",
                    },
                    {
                        videoKey: "twitch:shroud",
                        type: "twitch",
                        title: "shroud — Live",
                        channelName: "shroud",
                        channelUrl: "https://www.twitch.tv/shroud",
                        thumbnailUrl: "",
                        contentType: "live",
                        url: "https://www.twitch.tv/shroud",
                    },
                    {
                        videoKey: "kick:kick-vod-98231",
                        type: "kick",
                        title: "GTA RP — full session",
                        channelName: "xqc",
                        channelUrl: "https://kick.com/xqc",
                        thumbnailUrl: "",
                        contentType: "vod",
                        url: "https://kick.com/xqc/videos/kick-vod-98231",
                    },
                ];

                const totalDays = seedMode === "heavy" ? 90 : 14;
                if (seedMode === "heavy") {
                    for (let idx = 4; idx <= 27; idx++) {
                        const tag = `heavyVid${String(idx).padStart(3, "0")}`;
                        meta.push({
                            videoKey: `youtube:${tag}`,
                            type: "youtube",
                            title: `Heavy Benchmark Video #${idx}`,
                            channelName: `Channel ${idx % 6}`,
                            channelUrl: `https://www.youtube.com/@channel${idx % 6}`,
                            thumbnailUrl: "",
                        });
                    }
                }

                const siteRows: Array<{ day: string; usage: Record<string, number> }> = [];
                const historyRows: Array<{
                    day: string;
                    videos: Record<string, number>;
                }> = [];
                let totalBytes = 0;

                for (let ago = totalDays - 1; ago >= 0; ago--) {
                    const d = new Date();
                    d.setDate(d.getDate() - ago);
                    const day = dayStr(d);
                    const ytB = rand(250 * MB, 1400 * MB);
                    const twB = rand(120 * MB, 650 * MB);
                    const kkB = rand(60 * MB, 300 * MB);
                    const ghB = rand(15 * MB, 90 * MB);
                    const driveB = rand(10 * MB, 45 * MB);
                    const mailB = rand(5 * MB, 20 * MB);
                    const usage = {
                        "https://www.youtube.com": ytB,
                        "https://m.youtube.com": Math.round(ytB * 0.08),
                        "https://www.twitch.tv": twB,
                        "https://www.kick.com": kkB,
                        "https://github.com": ghB,
                        "https://drive.google.com": driveB,
                        "https://mail.google.com": mailB,
                    };
                    totalBytes += Object.values(usage).reduce((a, b) => a + b, 0);
                    const v = yt[ago % yt.length]!;
                    siteRows.push({ day, usage });
                    historyRows.push({
                        day,
                        videos: {
                            [`youtube:${v.tag}`]: Math.round(ytB * 0.8),
                            [ago % 2 === 0 ? "twitch:1234567890" : "twitch:shroud"]: Math.round(
                                twB * 0.8,
                            ),
                            "kick:kick-vod-98231": Math.round(kkB * 0.8),
                        },
                    });
                }

                const putAll = async (store: string, rows: unknown[]) => {
                    const tx = db.transaction([store], "readwrite");
                    await Promise.all(rows.map((r) => reqDone(tx.objectStore(store).put(r))));
                    await txDone(tx);
                };
                await putAll("siteUsage", siteRows);
                await putAll("watchHistory", historyRows);
                await putAll("videoMetaData", meta);

                const todayKey = dayStr(new Date());
                const todaySite = siteRows.find((r) => r.day === todayKey);
                const todayHist = historyRows.find((r) => r.day === todayKey);

                const siteTotals: Record<string, number> = {};
                for (const { usage } of siteRows) {
                    for (const [site, bytes] of Object.entries(usage)) {
                        siteTotals[site] = (siteTotals[site] ?? 0) + bytes;
                    }
                }

                return {
                    siteUsageDays: siteRows.length,
                    watchHistoryDays: historyRows.length,
                    videoMetaCount: meta.length,
                    latestDay: siteRows.at(-1)?.day ?? null,
                    totalBytes,
                    siteTotals,
                    todayUsage: todaySite?.usage ?? {},
                    todayWatchHistory: todayHist?.videos ?? {},
                    videoMetaKeys: meta.map((m) => m.videoKey),
                };
            } finally {
                db.close();
            }
        },
        {
            seedMode: mode,
            dbName: DB_NAME,
            idbVersion: DB_IDB_VERSION,
            stores: DB_STORES,
            storeNames: DB_STORE_NAMES,
        },
    );
}

export async function inspectDb(target: Worker): Promise<DbSnapshot> {
    return await target.evaluate(
        async ({ dbName }: { dbName: string }): Promise<DbSnapshot> => {
            const dayStr = (d: Date) => new Intl.DateTimeFormat("en-CA").format(d);
            const reqDone = <T>(r: IDBRequest<T>) =>
                new Promise<T>((res, rej) => {
                    r.addEventListener("success", () => res(r.result), { once: true });
                    r.addEventListener("error", () => rej(r.error), { once: true });
                });
            const db = await reqDone(indexedDB.open(dbName));
            try {
                const readStores = ["siteUsage", "watchHistory", "videoMetaData"] as const;
                const present = readStores.filter((name) => db.objectStoreNames.contains(name));
                if (present.length === 0) {
                    return {
                        siteUsageDays: 0,
                        watchHistoryDays: 0,
                        videoMetaCount: 0,
                        latestDay: null,
                        totalBytes: 0,
                        siteTotals: {},
                        todayUsage: {},
                        todayWatchHistory: {},
                        videoMetaKeys: [],
                    };
                }
                const tx = db.transaction(present, "readonly");
                const [sites, hist, meta] = await Promise.all([
                    db.objectStoreNames.contains("siteUsage")
                        ? reqDone<Array<{ day: string; usage: Record<string, number> }>>(
                              tx.objectStore("siteUsage").getAll(),
                          )
                        : Promise.resolve([]),
                    db.objectStoreNames.contains("watchHistory")
                        ? reqDone<Array<{ day: string; videos: Record<string, number> }>>(
                              tx.objectStore("watchHistory").getAll(),
                          )
                        : Promise.resolve([]),
                    db.objectStoreNames.contains("videoMetaData")
                        ? reqDone<Array<{ videoKey: string }>>(
                              tx.objectStore("videoMetaData").getAll(),
                          )
                        : Promise.resolve([]),
                ]);
                const days = sites.map((r) => r.day).toSorted();
                const siteTotals: Record<string, number> = {};
                for (const { usage } of sites) {
                    for (const [site, bytes] of Object.entries(usage ?? {})) {
                        siteTotals[site] = (siteTotals[site] ?? 0) + bytes;
                    }
                }
                const totalBytes = Object.values(siteTotals).reduce((a, b) => a + b, 0);
                const todayKey = dayStr(new Date());
                const todaySite = sites.find((r) => r.day === todayKey);
                const todayHist = hist.find((r) => r.day === todayKey);
                return {
                    siteUsageDays: sites.length,
                    watchHistoryDays: hist.length,
                    videoMetaCount: meta.length,
                    latestDay: days.at(-1) ?? null,
                    totalBytes,
                    siteTotals,
                    todayUsage: todaySite?.usage ?? {},
                    todayWatchHistory: todayHist?.videos ?? {},
                    videoMetaKeys: meta.map((m) => m.videoKey),
                };
            } finally {
                db.close();
            }
        },
        { dbName: DB_NAME },
    );
}
