import type {
    DateKey,
    Origin,
    PlatformId,
    SiteKey,
    UsageRange,
    VideoContentType,
    VideoKey,
} from "@app-types/types";
import { getLastNDays } from "@shared/utils/dateUtils";
import type { SiteUsage } from "@shared/utils/schema";
import { typedEntries } from "@shared/utils/utils";

import type { VideoMetadata, WatchHistory } from "@/db";

import { getSiteKey, sumBySite, type SiteUsageTotal } from "./domain";
import { parseVideoKey } from "./platformUrl";

export interface DailySiteUsage {
    date: DateKey;
    usage: number;
    sites: SiteUsageTotal[];
}

export interface SiteDailyUsageEntry {
    day: DateKey;
    bytes: number;
}

export interface SiteDailyUsageReport {
    totalBytes: number;
    days: SiteDailyUsageEntry[];
}

interface PngExportDay {
    date: DateKey;
    bytes: number;
}

export interface PngExportReport {
    /** Exactly 30 days, oldest first; the last entry is today. Days without usage are 0. */
    days: PngExportDay[];
    /** Equals `summarizeRangeUsage(usage).month`. */
    totalBytes: number;
    dailyAverageBytes: number;
    /** Ties go to the most recent day. */
    busiestDay: PngExportDay;
}

export interface PlatformUsageTotal {
    platform: PlatformId;
    bytes: number;
}

export interface PlatformWatchRow {
    mediaId: string;
    usage: number;
    title: string | undefined;
    thumbnailUrl: string | undefined;
    channelName: string | undefined;
    channelUrl: string | undefined;
    contentType?: VideoContentType;
    url?: string;
    date: DateKey;
}

export function isMetadataMissingOrInvalid(
    metadata: { title?: string; thumbnailUrl?: string } | undefined,
): boolean {
    return !metadata?.title?.trim() || !metadata.thumbnailUrl?.trim();
}

export function sumOriginBytes(origins: Readonly<Record<Origin, number>>): number {
    let total = 0;
    for (const bytes of Object.values(origins)) {
        total += bytes;
    }
    return total;
}

export function getUsageNumber(usage: readonly SiteUsage[] | undefined): number {
    if (!usage) return 0;

    let total = 0;
    for (const item of usage) {
        total += sumOriginBytes(item.usage);
    }

    return total;
}

export function summarizeRangeUsage(usage: readonly SiteUsage[]): Record<UsageRange, number> {
    const totals: Record<UsageRange, number> = {
        today: 0,
        week: 0,
        month: 0,
        lifetime: 0,
    };

    if (usage.length === 0) return totals;

    const last30Days = getLastNDays(30);
    const todayKey = last30Days[0];
    const weekDays = new Set(last30Days.slice(0, 7));
    const monthDays = new Set(last30Days);

    for (const entry of usage) {
        const dayBytes = sumOriginBytes(entry.usage);
        totals.lifetime += dayBytes;
        if (entry.day === todayKey) totals.today += dayBytes;
        if (weekDays.has(entry.day)) totals.week += dayBytes;
        if (monthDays.has(entry.day)) totals.month += dayBytes;
    }

    return totals;
}

const PNG_EXPORT_DAY_COUNT = 30;

/** Daily all-sites totals for the `"month"` Usage Range, or `undefined` when it has no usage. */
export function buildPngExportReport(usage: readonly SiteUsage[]): PngExportReport | undefined {
    const bytesByDay = new Map<DateKey, number>();
    for (const entry of usage) {
        bytesByDay.set(entry.day, (bytesByDay.get(entry.day) ?? 0) + sumOriginBytes(entry.usage));
    }

    const days = getLastNDays(PNG_EXPORT_DAY_COUNT)
        .toReversed()
        .map((date) => ({ date, bytes: bytesByDay.get(date) ?? 0 }));

    let totalBytes = 0;
    let busiestDay = days[0]!;
    for (const day of days) {
        totalBytes += day.bytes;
        if (day.bytes >= busiestDay.bytes) busiestDay = day;
    }

    if (totalBytes === 0) return undefined;

    return {
        days,
        totalBytes,
        dailyAverageBytes: totalBytes / PNG_EXPORT_DAY_COUNT,
        busiestDay,
    };
}

export function aggregateSitesUsage(usage: readonly SiteUsage[]): SiteUsageTotal[] {
    const usageByOrigin: Record<Origin, number> = {};

    for (const { usage: originUsage } of usage) {
        for (const [origin, bytes] of typedEntries(originUsage)) {
            usageByOrigin[origin] = (usageByOrigin[origin] ?? 0) + bytes;
        }
    }

    return Array.from(sumBySite(usageByOrigin).values()).toSorted((a, b) => b.bytes - a.bytes);
}

export function summarizeDailyUsage(usage: readonly SiteUsage[]): DailySiteUsage[] {
    return usage.map(({ day, usage: sites }) => ({
        date: day,
        usage: sumOriginBytes(sites),
        sites: Array.from(sumBySite(sites).values()).toSorted((a, b) => b.bytes - a.bytes),
    }));
}

export function aggregateSiteDailyUsage(
    allUsage: readonly SiteUsage[],
    siteKey: SiteKey,
): SiteDailyUsageReport {
    const days: SiteDailyUsageEntry[] = [];
    let totalBytes = 0;

    for (const { day, usage } of allUsage) {
        let dayBytes = 0;
        for (const [origin, bytes] of typedEntries(usage)) {
            if (getSiteKey(origin) === siteKey) {
                dayBytes += bytes;
            }
        }

        if (dayBytes > 0) {
            days.push({ day, bytes: dayBytes });
            totalBytes += dayBytes;
        }
    }

    days.sort((a, b) => b.bytes - a.bytes);
    return { totalBytes, days };
}

export function aggregatePlatformTotals(history: readonly WatchHistory[]): PlatformUsageTotal[] {
    const totals = new Map<PlatformId, number>();

    for (const dayEntry of history) {
        for (const [videoKey, bytes] of typedEntries(dayEntry.videos)) {
            const { platform } = parseVideoKey(videoKey);
            totals.set(platform, (totals.get(platform) ?? 0) + bytes);
        }
    }

    return [...totals]
        .map(([platform, bytes]) => ({ platform, bytes }))
        .toSorted((a, b) => b.bytes - a.bytes);
}

export function joinPlatformWatchRows(
    matchedEntries: ReadonlyArray<{
        day: DateKey;
        videoKey: VideoKey;
        mediaId: string;
        bytes: number;
    }>,
    metadataByKey: ReadonlyMap<VideoKey, VideoMetadata>,
): PlatformWatchRow[] {
    return matchedEntries
        .map(({ day, videoKey, mediaId, bytes }) => {
            const videoMetadata = metadataByKey.get(videoKey);
            return {
                mediaId,
                usage: bytes,
                date: day,
                title: videoMetadata?.title,
                channelName: videoMetadata?.channelName,
                channelUrl: videoMetadata?.channelUrl,
                thumbnailUrl: videoMetadata?.thumbnailUrl,
                contentType: videoMetadata?.contentType,
                url: videoMetadata?.url || undefined,
            };
        })
        .toSorted((a, b) => b.usage - a.usage);
}
