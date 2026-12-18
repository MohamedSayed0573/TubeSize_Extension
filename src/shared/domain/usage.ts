import type { DateKey, Origin, PlatformId, SiteKey, UsageScope, VideoKey } from "@app-types/types";
import { getLastNDays, isValidDateKey } from "@shared/utils/dateUtils";
import { typedEntries } from "@shared/utils/utils";

import { refreshUsageBadge } from "@/badge";
import {
    clearDatabaseData,
    deleteSiteUsageOrigins,
    deleteUsageDay,
    deleteWatchHistoryEntry,
    getAllSiteUsage,
    getAllWatchHistory,
    getSiteUsage,
    getSiteUsageByDate,
    getVideoMetadataByVideoKey,
    getWatchHistoryByDate,
    setAllSiteUsage,
    type SiteUsage,
    type VideoMetadata,
    type WatchHistory,
} from "@/db";

import { getSiteKey, isOrigin, sumBySite } from "./domain";
import { parseVideoKey, toVideoKey } from "./platformUrl";
import {
    aggregatePlatformTotals,
    aggregateSiteDailyUsage,
    joinPlatformWatchRows,
    sumOriginBytes,
    type PlatformUsageTotal,
    type PlatformWatchRow,
    type SiteDailyUsageReport,
} from "./usageAggregation";

type DayKeyQuery = { kind: "all" } | { kind: "days"; days: DateKey[] };

export interface TodayUsageSummary {
    totalBytes: number;
    siteBytes: number;
}

function scopeToDateKey(scope: UsageScope): DayKeyQuery {
    if (scope.type === "date") return { kind: "days", days: [scope.date] };
    if (scope.range === "lifetime") return { kind: "all" };
    if (scope.range === "today") return { kind: "days", days: getLastNDays(1) };
    if (scope.range === "week") return { kind: "days", days: getLastNDays(7) };
    return { kind: "days", days: getLastNDays(30) };
}

export async function getScopedSiteUsage(scope?: UsageScope): Promise<SiteUsage[]> {
    if (!scope) return await getAllSiteUsage();

    const dateKey = scopeToDateKey(scope);
    if (dateKey.kind === "all") return await getAllSiteUsage();

    return await getSiteUsageByDate(dateKey.days);
}

async function getScopedWatchHistory(scope?: UsageScope): Promise<WatchHistory[]> {
    if (!scope) return await getAllWatchHistory();

    const dateKey = scopeToDateKey(scope);
    if (dateKey.kind === "all") return await getAllWatchHistory();

    return await getWatchHistoryByDate(dateKey.days);
}

export async function getTodayUsageSummary(
    siteKey?: SiteKey,
    day?: DateKey,
): Promise<TodayUsageSummary> {
    const siteUsage = await getSiteUsage(day);
    if (!siteUsage) return { totalBytes: 0, siteBytes: 0 };

    return {
        totalBytes: sumOriginBytes(siteUsage.usage),
        siteBytes: siteKey ? (sumBySite(siteUsage.usage).get(siteKey)?.bytes ?? 0) : 0,
    };
}

export async function getSiteDailyUsage(siteKey: SiteKey): Promise<SiteDailyUsageReport> {
    const allUsage = await getAllSiteUsage();
    return aggregateSiteDailyUsage(allUsage, siteKey);
}

export async function getPlatformUsageTotals(scope: UsageScope): Promise<PlatformUsageTotal[]> {
    const history = await getScopedWatchHistory(scope);
    return aggregatePlatformTotals(history);
}

export async function getPlatformWatchReport(
    platform: PlatformId,
    scope: UsageScope,
): Promise<PlatformWatchRow[]> {
    const history = await getScopedWatchHistory(scope);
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
    for (const { day, usage } of siteUsage) {
        if (!isValidDateKey(day)) continue;

        const usageRecords: Record<Origin, number> = {};
        let hasEntries = false;

        for (const [origin, bytes] of typedEntries(usage)) {
            if (!isValidExportEntry(origin, bytes)) continue;
            usageRecords[origin] = bytes;
            hasEntries = true;
        }

        if (hasEntries) {
            filtered.push({ day, usage: usageRecords });
        }
    }

    if (filtered.length === 0) return undefined;
    return JSON.stringify(filtered);
}

export async function importSiteUsageJson(jsonText: string): Promise<SiteUsage[]> {
    const { ImportSchema } = await import("@shared/utils/schema");
    const parsed: unknown = JSON.parse(jsonText);
    const result = ImportSchema.safeParse(parsed);
    if (!result.success) {
        throw new Error(result.error.message);
    }

    await setAllSiteUsage(result.data);
    await refreshUsageBadge();
    return result.data;
}

export async function clearAllUsage(): Promise<void> {
    await clearDatabaseData();
    await refreshUsageBadge();
}

/** Deletes a site's recorded traffic across every day. Watch history is untouched. */
export async function deleteSiteUsage(siteKey: SiteKey): Promise<void> {
    await deleteSiteUsageOrigins((origin) => getSiteKey(origin) === siteKey);
    await refreshUsageBadge();
}

/** Deletes all site usage and watch history recorded on one day. */
export async function deleteDayUsage(day: DateKey): Promise<void> {
    await deleteUsageDay(day);
    await refreshUsageBadge();
}

/** Deletes one watched video's entry for one day (site usage is untouched). */
export async function deleteWatchedVideo(
    platform: PlatformId,
    mediaId: string,
    day: DateKey,
): Promise<void> {
    await deleteWatchHistoryEntry(day, toVideoKey(platform, mediaId));
}
