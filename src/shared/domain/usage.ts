import type { DateKey, Origin, PlatformId, SiteKey, UsageScope, VideoKey } from "@app-types/types";
import { getScopeDates, isValidDateKey } from "@shared/utils/dateUtils";
import { typedEntries } from "@shared/utils/utils";

import {
    getAllSiteUsage,
    getAllWatchHistory,
    getSiteUsage,
    getSiteUsageByDateRange,
    getVideoMetadataByVideoKey,
    getWatchHistoryByDateRange,
    type SiteUsage,
    type VideoMetadata,
    type WatchHistory,
} from "@/db";

import { isOrigin, sumBySite } from "./domain";
import { parseVideoKey } from "./platformUrl";
import {
    aggregatePlatformTotals,
    aggregateSiteDailyUsage,
    joinPlatformWatchRows,
    sumOriginBytes,
    type PlatformUsageTotal,
    type PlatformWatchRow,
    type SiteDailyUsageReport,
} from "./usageAggregation";

export interface TodayUsageSummary {
    totalBytes: number;
    uploadedBytes: number;
    siteBytes: number;
    siteUploadedBytes: number;
}

export async function getScopedSiteUsage(
    scope: UsageScope | undefined,
    today: DateKey,
): Promise<SiteUsage[]> {
    const dates = scope && getScopeDates(scope, today);
    return await (dates ? getSiteUsageByDateRange(dates.from, dates.to) : getAllSiteUsage());
}

async function getScopedWatchHistory(scope: UsageScope, today: DateKey): Promise<WatchHistory[]> {
    const dates = getScopeDates(scope, today);
    return await (dates ? getWatchHistoryByDateRange(dates.from, dates.to) : getAllWatchHistory());
}

export async function getTodayUsageSummary(
    siteKey: SiteKey | undefined,
    today: DateKey,
): Promise<TodayUsageSummary> {
    const { usage = {}, uploads = {} } = (await getSiteUsage(today)) ?? {};
    const getSiteBytes = (origins: Record<Origin, number>) =>
        siteKey ? (sumBySite(origins).get(siteKey)?.bytes ?? 0) : 0;

    return {
        totalBytes: sumOriginBytes(usage),
        uploadedBytes: sumOriginBytes(uploads),
        siteBytes: getSiteBytes(usage),
        siteUploadedBytes: getSiteBytes(uploads),
    };
}

export async function getSiteDailyUsage(siteKey: SiteKey): Promise<SiteDailyUsageReport> {
    const allUsage = await getAllSiteUsage();
    return aggregateSiteDailyUsage(allUsage, siteKey);
}

export async function getPlatformUsageTotals(
    scope: UsageScope,
    today: DateKey,
): Promise<PlatformUsageTotal[]> {
    const history = await getScopedWatchHistory(scope, today);
    return aggregatePlatformTotals(history);
}

export async function getPlatformWatchReport(
    platform: PlatformId,
    scope: UsageScope,
    today: DateKey,
): Promise<PlatformWatchRow[]> {
    const history = await getScopedWatchHistory(scope, today);
    const matchedEntries: Array<{
        day: DateKey;
        videoKey: VideoKey;
        mediaId: string;
        bytes: number;
    }> = [];
    const videoKeys = new Set<VideoKey>();

    for (const { day, videos } of history) {
        for (const [videoKey, bytes] of typedEntries(videos)) {
            const parsed = parseVideoKey(videoKey);
            if (parsed.platform !== platform) continue;

            matchedEntries.push({ day, videoKey, mediaId: parsed.mediaId, bytes });
            videoKeys.add(videoKey);
        }
    }

    if (matchedEntries.length === 0) return [];

    const metadataList = await getVideoMetadataByVideoKey([...videoKeys]);
    const metadataByKey = new Map<VideoKey, VideoMetadata>(
        metadataList.map((metadata) => [metadata.videoKey, metadata]),
    );

    return joinPlatformWatchRows(matchedEntries, metadataByKey);
}

function isValidExportEntry(origin: string, bytes: number): boolean {
    return typeof bytes === "number" && Number.isFinite(bytes) && bytes >= 0 && isOrigin(origin);
}

export async function exportSiteUsageJson(): Promise<string | undefined> {
    const siteUsage = await getAllSiteUsage();
    if (siteUsage.length === 0) return undefined;

    const filtered: SiteUsage[] = [];
    for (const { day, usage, uploads } of siteUsage) {
        if (!isValidDateKey(day)) continue;

        const usageRecords: Record<Origin, number> = {};
        const uploadRecords: Record<Origin, number> = {};
        let hasEntries = false;

        for (const [origin, bytes] of typedEntries(usage)) {
            if (!isValidExportEntry(origin, bytes)) continue;
            usageRecords[origin] = bytes;
            const uploaded = uploads?.[origin];
            if (uploaded) uploadRecords[origin] = uploaded;
            hasEntries = true;
        }

        if (hasEntries) {
            filtered.push({
                day,
                usage: usageRecords,
                ...(uploads && { uploads: uploadRecords }),
            });
        }
    }

    if (filtered.length === 0) return undefined;
    return JSON.stringify(filtered);
}
