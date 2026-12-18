import type { DateKey, Origin, PlatformId, VideoContentType, VideoKey } from "@app-types/types";
import { DB_NAME, DB_SCHEMA_VERSION, DB_STORES } from "@shared/domain/dbSchema";
import { toVideoKey } from "@shared/domain/platformUrl";
import { getDateKey } from "@shared/utils/dateUtils";
import type { SiteUsage } from "@shared/utils/schema";
import { typedEntries } from "@shared/utils/utils";
import { Dexie, type Table } from "dexie";

export type { SiteUsage };

export interface WatchHistory {
    day: DateKey;
    videos: Record<VideoKey, number>;
}

export interface VideoMetadata {
    videoKey: VideoKey;
    type: PlatformId;
    title: string;
    channelName: string;
    channelUrl: string;
    thumbnailUrl: string;
    contentType?: VideoContentType;
    url?: string;
}

export type VideoMetadataInput = Omit<VideoMetadata, "videoKey"> & {
    mediaId: string;
};

export interface DownloadCheckpoint {
    id: number;
    startTime: string;
    bytesReceived: number;
}

export interface UsageCommitBatch {
    origins?: Record<Origin, number>;
    videos?: Record<VideoKey, number>;
}

export interface DownloadCommitBatch {
    usage: Record<Origin, number>;
    upserts: DownloadCheckpoint[];
    deletes: number[];
}

class TubeSizeDatabase extends Dexie {
    siteUsage!: Table<SiteUsage, DateKey>;
    watchHistory!: Table<WatchHistory, DateKey>;
    videoMetaData!: Table<VideoMetadata, VideoKey>;
    downloadCheckpoints!: Table<DownloadCheckpoint, number>;

    constructor() {
        super(DB_NAME);
        this.version(1).stores({
            siteUsage: "day",
            watchHistory: "day",
            videoMetaData: "videoKey",
        });
        this.version(DB_SCHEMA_VERSION).stores(DB_STORES);
    }
}

const database = new TubeSizeDatabase();

export const MAX_SAFE_BYTES = Number.MAX_SAFE_INTEGER;

export function addSafeBytes(current: number, delta: number): number {
    const base = Number.isFinite(current) && current > 0 ? Math.min(current, MAX_SAFE_BYTES) : 0;
    if (!Number.isFinite(delta) || delta <= 0) return base;
    const remaining = MAX_SAFE_BYTES - base;
    return delta >= remaining ? MAX_SAFE_BYTES : base + delta;
}

function collectValidEntries<K extends string>(
    entries?: Readonly<Record<K, number>>,
): Array<[K, number]> {
    if (!entries) return [];
    const validEntries: Array<[K, number]> = [];
    for (const [key, bytes] of typedEntries(entries)) {
        const clamped = addSafeBytes(0, bytes);
        if (clamped > 0) validEntries.push([key, clamped]);
    }
    return validEntries;
}

function mergeByteMap<K extends string>(
    target: Record<K, number>,
    validEntries: ReadonlyArray<[K, number]>,
) {
    for (const [key, bytes] of validEntries) {
        target[key] = addSafeBytes(target[key] ?? 0, bytes);
    }
}

async function mergeDailyTableInTx<K extends string, TRecord extends { day: DateKey }>(
    table: Table<TRecord, DateKey>,
    day: DateKey,
    validEntries: ReadonlyArray<[K, number]>,
    getMap: (record: TRecord) => Record<K, number>,
    createRecord: (day: DateKey) => TRecord,
) {
    const existing = await table.get(day);

    if (existing) {
        mergeByteMap(getMap(existing), validEntries);
        await table.put(existing);
    } else {
        const record = createRecord(day);
        mergeByteMap(getMap(record), validEntries);
        await table.add(record);
    }
}

async function mergeSiteUsageInTx(day: DateKey, validEntries: ReadonlyArray<[Origin, number]>) {
    await mergeDailyTableInTx(
        database.siteUsage,
        day,
        validEntries,
        (record) => record.usage,
        (recordDay) => ({ day: recordDay, usage: {} }),
    );
}

export async function commitUsageBatch(batch: UsageCommitBatch): Promise<boolean> {
    const validOrigins = collectValidEntries(batch.origins);
    const validVideos = collectValidEntries(batch.videos);
    if (validOrigins.length === 0 && validVideos.length === 0) return false;

    const day = getDateKey();
    const tables: Table[] = [];
    if (validOrigins.length > 0) tables.push(database.siteUsage);
    if (validVideos.length > 0) tables.push(database.watchHistory);

    await database.transaction("readwrite", tables, async () => {
        if (validOrigins.length > 0) {
            await mergeSiteUsageInTx(day, validOrigins);
        }

        if (validVideos.length > 0) {
            await mergeDailyTableInTx(
                database.watchHistory,
                day,
                validVideos,
                (record) => record.videos,
                (recordDay) => ({ day: recordDay, videos: {} }),
            );
        }
    });

    return validOrigins.length > 0;
}

export async function addSiteUsage(siteUsage: Record<Origin, number>) {
    await commitUsageBatch({ origins: siteUsage });
}

export async function getSiteUsage(day = getDateKey(new Date())) {
    return await database.siteUsage.get(day);
}

export async function getAllSiteUsage(): Promise<SiteUsage[]> {
    return await database.siteUsage.toArray();
}

export async function setAllSiteUsage(data: SiteUsage[]) {
    await database.transaction("readwrite", database.siteUsage, async () => {
        await database.siteUsage.clear();
        await database.siteUsage.bulkAdd(data);
    });
}

export async function getSiteUsageByDate(day: DateKey): Promise<SiteUsage | undefined>;
export async function getSiteUsageByDate(day: DateKey[]): Promise<SiteUsage[]>;
export async function getSiteUsageByDate(day: DateKey | DateKey[]) {
    return Array.isArray(day)
        ? database.siteUsage.where("day").anyOf(day).toArray()
        : database.siteUsage.get(day);
}

export async function addWatchHistory(watchHistory: Record<VideoKey, number>) {
    await commitUsageBatch({ videos: watchHistory });
}

export async function getAllWatchHistory(): Promise<WatchHistory[]> {
    return await database.watchHistory.toArray();
}

export async function getWatchHistoryByDate(day: DateKey): Promise<WatchHistory | undefined>;
export async function getWatchHistoryByDate(day: DateKey[]): Promise<WatchHistory[]>;
export async function getWatchHistoryByDate(day: DateKey | DateKey[]) {
    return Array.isArray(day)
        ? // eslint-disable-next-line unicorn/no-array-reverse -- Dexie Collection.reverse() sets query order, not Array#reverse
          database.watchHistory.where("day").anyOf(day).reverse().toArray()
        : database.watchHistory.get(day);
}

export async function addVideoMetadata({ mediaId, ...metadata }: VideoMetadataInput) {
    const videoKey = toVideoKey(metadata.type, mediaId);
    await database.videoMetaData.put({ ...metadata, videoKey });
}

export async function getVideoMetadataByVideoKey(
    videoKey: VideoKey,
): Promise<VideoMetadata | undefined>;
export async function getVideoMetadataByVideoKey(videoKey: VideoKey[]): Promise<VideoMetadata[]>;
export async function getVideoMetadataByVideoKey(videoKey: VideoKey | VideoKey[]) {
    return Array.isArray(videoKey)
        ? database.videoMetaData.where("videoKey").anyOf(videoKey).toArray()
        : database.videoMetaData.get(videoKey);
}

export async function getDownloadCheckpoints(): Promise<DownloadCheckpoint[]> {
    return await database.downloadCheckpoints.toArray();
}

export async function commitDownloadProgress(batch: DownloadCommitBatch) {
    const validUsage = collectValidEntries(batch.usage);

    if (validUsage.length === 0 && batch.upserts.length === 0 && batch.deletes.length === 0) {
        return;
    }

    const day = getDateKey();

    await database.transaction(
        "readwrite",
        [database.siteUsage, database.downloadCheckpoints],
        async () => {
            if (validUsage.length > 0) {
                await mergeSiteUsageInTx(day, validUsage);
            }

            if (batch.upserts.length > 0) {
                await database.downloadCheckpoints.bulkPut(batch.upserts);
            }

            if (batch.deletes.length > 0) {
                await database.downloadCheckpoints.bulkDelete(batch.deletes);
            }
        },
    );
}

export async function clearDownloadCheckpoints(): Promise<void> {
    await database.downloadCheckpoints.clear();
}

export async function clearDatabaseData() {
    await database.transaction(
        "readwrite",
        [
            database.siteUsage,
            database.watchHistory,
            database.videoMetaData,
            database.downloadCheckpoints,
        ],
        async () => {
            await database.siteUsage.clear();
            await database.watchHistory.clear();
            await database.videoMetaData.clear();
            await database.downloadCheckpoints.clear();
        },
    );
}

async function pruneOrphanVideoMetadataInTx(candidates: Iterable<VideoKey>) {
    const orphans = new Set(candidates);
    if (orphans.size === 0) return;

    await database.watchHistory.each(({ videos }) => {
        for (const [videoKey] of typedEntries(videos)) orphans.delete(videoKey);
    });

    if (orphans.size > 0) {
        await database.videoMetaData.bulkDelete([...orphans]);
    }
}

/**
 * Removes every `siteUsage` origin entry accepted by `matchOrigin` across all
 * days, deleting day records left empty.
 */
export async function deleteSiteUsageOrigins(
    matchOrigin: (origin: Origin) => boolean,
): Promise<void> {
    await database.transaction("readwrite", database.siteUsage, async () => {
        const updated: SiteUsage[] = [];
        const emptied: DateKey[] = [];

        await database.siteUsage.each((record) => {
            let changed = false;
            for (const [origin] of typedEntries(record.usage)) {
                if (!matchOrigin(origin)) continue;
                delete record.usage[origin];
                changed = true;
            }
            if (!changed) return;
            if (Object.keys(record.usage).length === 0) emptied.push(record.day);
            else updated.push(record);
        });

        if (updated.length > 0) await database.siteUsage.bulkPut(updated);
        if (emptied.length > 0) await database.siteUsage.bulkDelete(emptied);
    });
}

/**
 * Deletes one day's `siteUsage` and `watchHistory` records, plus metadata for
 * videos no longer referenced by any remaining day.
 */
export async function deleteUsageDay(day: DateKey): Promise<void> {
    await database.transaction(
        "readwrite",
        [database.siteUsage, database.watchHistory, database.videoMetaData],
        async () => {
            const history = await database.watchHistory.get(day);
            await database.siteUsage.delete(day);
            await database.watchHistory.delete(day);
            if (history)
                await pruneOrphanVideoMetadataInTx(
                    typedEntries(history.videos).map(([videoKey]) => videoKey),
                );
        },
    );
}

/**
 * Removes one video's bytes from one day's `watchHistory`, deleting the day
 * record if left empty and the video's metadata if no other day references it.
 * `siteUsage` is untouched: origin traffic is measured independently of video
 * attribution.
 */
export async function deleteWatchHistoryEntry(day: DateKey, videoKey: VideoKey): Promise<void> {
    await database.transaction(
        "readwrite",
        [database.watchHistory, database.videoMetaData],
        async () => {
            const record = await database.watchHistory.get(day);
            if (!record || !Object.hasOwn(record.videos, videoKey)) return;

            delete record.videos[videoKey];
            if (Object.keys(record.videos).length === 0) {
                await database.watchHistory.delete(day);
            } else {
                await database.watchHistory.put(record);
            }
            await pruneOrphanVideoMetadataInTx([videoKey]);
        },
    );
}
