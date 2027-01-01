/* eslint-disable unicorn/consistent-function-scoping -- serialized into Playwright Worker.evaluate */
import type { Worker } from "@playwright/test";

import {
    DB_IDB_VERSION,
    DB_NAME,
    DB_STORE_NAMES,
    DB_STORES,
} from "../../src/shared/domain/dbSchema";
import { toVideoKey } from "../../src/shared/domain/platformUrl";
import { buildSampleUsage } from "../../src/shared/domain/sampleUsage";
import type { SiteUsage } from "../../src/shared/utils/schema";

type UsageRecords = ReturnType<typeof buildSampleUsage>;

export type SeedMode = "full" | "heavy" | "empty";

export interface DbSnapshot {
    siteUsageDays: number;
    watchHistoryDays: number;
    videoMetaCount: number;
    totalBytes: number;
    siteTotals: Record<string, number>;
    todayUsage: Record<string, number>;
    todayUploads: Record<string, number>;
    todayWatchHistory: Record<string, number>;
}

/** What a site used today, split by direction. */
export interface Traffic {
    downloaded: number;
    uploaded: number;
}

/** Splits today's total for a site, so a check can't look at one direction and miss the other. */
export function readTraffic(
    { todayUsage, todayUploads }: Pick<DbSnapshot, "todayUsage" | "todayUploads">,
    origin: string,
): Traffic {
    const uploaded = todayUploads[origin] ?? 0;
    return { downloaded: (todayUsage[origin] ?? 0) - uploaded, uploaded };
}

function buildSeedRecords(mode: SeedMode): UsageRecords | undefined {
    if (mode === "empty") return undefined;
    if (mode === "full") return buildSampleUsage(14);

    const records = buildSampleUsage(90);
    const benchmarkVideos = Array.from(
        { length: 24 },
        (_, index): UsageRecords["videoMetadata"][number] => {
            const number = index + 4;
            const channel = number % 6;
            return {
                videoKey: toVideoKey("youtube", `heavyVid${String(number).padStart(3, "0")}`),
                type: "youtube",
                title: `Heavy Benchmark Video #${number}`,
                channelName: `Channel ${channel}`,
                channelUrl: `https://www.youtube.com/@channel${channel}`,
                thumbnailUrl: "",
            };
        },
    );
    return { ...records, videoMetadata: [...records.videoMetadata, ...benchmarkVideos] };
}

export async function applySeed(target: Worker, mode: SeedMode): Promise<DbSnapshot> {
    return await target.evaluate(
        async ({
            records,
            dbName,
            idbVersion,
            stores,
            storeNames,
        }: {
            records: UsageRecords | undefined;
            dbName: string;
            idbVersion: number;
            stores: Record<string, string>;
            storeNames: readonly string[];
        }): Promise<DbSnapshot> => {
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

                if (!records) {
                    return {
                        siteUsageDays: 0,
                        watchHistoryDays: 0,
                        videoMetaCount: 0,
                        totalBytes: 0,
                        siteTotals: {},
                        todayUsage: {},
                        todayUploads: {},
                        todayWatchHistory: {},
                    };
                }

                const { siteUsage, watchHistory, videoMetadata } = records;
                const putAll = async (store: string, rows: unknown[]) => {
                    const tx = db.transaction([store], "readwrite");
                    await Promise.all(rows.map((r) => reqDone(tx.objectStore(store).put(r))));
                    await txDone(tx);
                };
                await putAll("siteUsage", siteUsage);
                await putAll("watchHistory", watchHistory);
                await putAll("videoMetaData", videoMetadata);

                const todayKey = dayStr(new Date());
                const todaySite = siteUsage.find((r) => r.day === todayKey);
                const todayHist = watchHistory.find((r) => r.day === todayKey);

                const siteTotals: Record<string, number> = {};
                for (const { usage } of siteUsage) {
                    for (const [site, bytes] of Object.entries(usage)) {
                        siteTotals[site] = (siteTotals[site] ?? 0) + bytes;
                    }
                }

                return {
                    siteUsageDays: siteUsage.length,
                    watchHistoryDays: watchHistory.length,
                    videoMetaCount: videoMetadata.length,
                    totalBytes: Object.values(siteTotals).reduce((a, b) => a + b, 0),
                    siteTotals,
                    todayUsage: todaySite?.usage ?? {},
                    todayUploads: todaySite?.uploads ?? {},
                    todayWatchHistory: todayHist?.videos ?? {},
                };
            } finally {
                db.close();
            }
        },
        {
            records: buildSeedRecords(mode),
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
                        totalBytes: 0,
                        siteTotals: {},
                        todayUsage: {},
                        todayUploads: {},
                        todayWatchHistory: {},
                    };
                }
                const tx = db.transaction(present, "readonly");
                const [sites, hist, meta] = await Promise.all([
                    db.objectStoreNames.contains("siteUsage")
                        ? reqDone<SiteUsage[]>(tx.objectStore("siteUsage").getAll())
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
                    totalBytes,
                    siteTotals,
                    todayUsage: todaySite?.usage ?? {},
                    todayUploads: todaySite?.uploads ?? {},
                    todayWatchHistory: todayHist?.videos ?? {},
                };
            } finally {
                db.close();
            }
        },
        { dbName: DB_NAME },
    );
}
