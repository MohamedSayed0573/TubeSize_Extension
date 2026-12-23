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

export interface UsageRecords {
    siteUsage: SiteUsage[];
    watchHistory: WatchHistory[];
    videoMetadata: VideoMetadata[];
}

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
    await database.transaction(
        "readwrite",
        [database.siteUsage, database.downloadCheckpoints],
        async () => {
            await database.siteUsage.clear();
            await database.siteUsage.bulkAdd(data);
            await database.downloadCheckpoints.clear();
        },
    );
}

export async function putUsageRecords(records: UsageRecords): Promise<void> {
    await database.transaction(
        "readwrite",
        [database.siteUsage, database.watchHistory, database.videoMetaData],
        async () => {
            await database.siteUsage.bulkPut(records.siteUsage);
            await database.watchHistory.bulkPut(records.watchHistory);
            await database.videoMetaData.bulkPut(records.videoMetadata);
        },
    );
}

export async function getSiteUsageByDate(day: DateKey): Promise<SiteUsage | undefined>;
export async function getSiteUsageByDate(day: DateKey[]): Promise<SiteUsage[]>;
export async function getSiteUsageByDate(day: DateKey | DateKey[]) {
    return Array.isArray(day)
        ? database.siteUsage.where("day").anyOf(day).toArray()
        : database.siteUsage.get(day);
}

export async function getSiteUsageByDateRange(from: DateKey, to: DateKey): Promise<SiteUsage[]> {
    if (from > to) return [];
    return await database.siteUsage.where("day").between(from, to, true, true).toArray();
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

export async function getWatchHistoryByDateRange(
    from: DateKey,
    to: DateKey,
): Promise<WatchHistory[]> {
    if (from > to) return [];
    const range = database.watchHistory.where("day").between(from, to, true, true);
    // eslint-disable-next-line unicorn/no-array-reverse -- Dexie Collection.reverse() sets query order, not Array#reverse
    return await range.reverse().toArray();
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

async function pruneOrphanVideoMetadataInTx(videoKeys: VideoKey[]) {
    const orphans = new Set(videoKeys);
    await database.watchHistory.each(({ videos }) => {
        for (const [videoKey] of typedEntries(videos)) orphans.delete(videoKey);
    });
    await database.videoMetaData.bulkDelete([...orphans]);
}

function deleteModifiedRecord(ref: { value: unknown }) {
    delete (ref as Partial<typeof ref>).value;
}

export async function deleteSiteUsageOrigins(
    matchOrigin: (origin: Origin) => boolean,
): Promise<void> {
    await database.siteUsage.toCollection().modify((record, ref) => {
        const origins = typedEntries(record.usage).map(([origin]) => origin);
        const matched = origins.filter((origin) => matchOrigin(origin));
        if (matched.length === 0) return false;
        for (const origin of matched) delete record.usage[origin];
        if (matched.length === origins.length) deleteModifiedRecord(ref);
        return true;
    });
}

/** Both dates are included. */
export async function deleteUsageDates(from: DateKey, to: DateKey): Promise<void> {
    await database.transaction(
        "readwrite",
        [database.siteUsage, database.watchHistory, database.videoMetaData],
        async () => {
            const siteUsage = database.siteUsage.where("day").between(from, to, true, true);
            const watchHistory = database.watchHistory.where("day").between(from, to, true, true);
            const deletedHistory = await watchHistory.toArray();
            await siteUsage.delete();
            await watchHistory.delete();
            await pruneOrphanVideoMetadataInTx(
                deletedHistory.flatMap(({ videos }) =>
                    typedEntries(videos).map(([videoKey]) => videoKey),
                ),
            );
        },
    );
}

export async function deleteWatchHistoryEntry(day: DateKey, videoKey: VideoKey): Promise<void> {
    await database.transaction(
        "readwrite",
        [database.watchHistory, database.videoMetaData],
        async () => {
            const record = await database.watchHistory.get(day);
            if (!record) return;
            delete record.videos[videoKey];
            if (Object.keys(record.videos).length > 0) await database.watchHistory.put(record);
            else await database.watchHistory.delete(day);
            await pruneOrphanVideoMetadataInTx([videoKey]);
        },
    );
}
