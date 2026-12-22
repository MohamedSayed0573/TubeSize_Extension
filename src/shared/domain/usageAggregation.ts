import type {
    DateKey,
    Origin,
    PlatformId,
    SiteKey,
    UsageRange,
    VideoContentType,
    VideoKey,
} from "@app-types/types";
import { countDaysInclusive, getDateKey, shiftDateKey } from "@shared/utils/dateUtils";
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

export interface RangeUsageSummary {
    totalBytes: number;
    dailyAverageBytes?: number;
    trendPercent?: number;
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

function buildRangeSummary(
    totalBytes: number,
    dailyAverageBytes?: number,
    previousTotalBytes?: number,
): RangeUsageSummary {
    const summary: RangeUsageSummary = { totalBytes };
    if (dailyAverageBytes !== undefined) {
        summary.dailyAverageBytes = dailyAverageBytes;
    }
    if (previousTotalBytes !== undefined && previousTotalBytes > 0) {
        const rounded = Math.round(((totalBytes - previousTotalBytes) / previousTotalBytes) * 100);
        summary.trendPercent = rounded === 0 ? 0 : rounded;
    }
    return summary;
}

/**
 * Totals per `UsageRange`, plus a daily average over the observed span (the
 * window, capped at the days since the first stored record) and a trend versus
 * the previous equal window once enough history exists to compare.
 */
export function summarizeRangeUsage(
    usage: readonly SiteUsage[],
    today: DateKey = getDateKey(),
): Record<UsageRange, RangeUsageSummary> {
    if (usage.length === 0) {
        return {
            today: { totalBytes: 0 },
            week: { totalBytes: 0 },
            month: { totalBytes: 0 },
            lifetime: { totalBytes: 0 },
        };
    }

    const yesterday = shiftDateKey(today, -1);
    const weekStart = shiftDateKey(today, -6);
    const prevWeekStart = shiftDateKey(today, -13);
    const prevWeekEnd = shiftDateKey(today, -7);
    const monthStart = shiftDateKey(today, -29);
    const prevMonthStart = shiftDateKey(today, -59);
    const prevMonthEnd = shiftDateKey(today, -30);

    let todayTotal = 0;
    let yesterdayTotal = 0;
    let weekTotal = 0;
    let prevWeekTotal = 0;
    let monthTotal = 0;
    let prevMonthTotal = 0;
    let lifetimeTotal = 0;
    let earliestDay: DateKey | undefined;

    for (const entry of usage) {
        const dayBytes = sumOriginBytes(entry.usage);
        lifetimeTotal += dayBytes;

        if (entry.day <= today && (!earliestDay || entry.day < earliestDay)) {
            earliestDay = entry.day;
        }
        if (entry.day === today) todayTotal += dayBytes;
        if (entry.day === yesterday) yesterdayTotal += dayBytes;
        if (entry.day >= weekStart && entry.day <= today) weekTotal += dayBytes;
        if (entry.day >= prevWeekStart && entry.day <= prevWeekEnd) prevWeekTotal += dayBytes;
        if (entry.day >= monthStart && entry.day <= today) monthTotal += dayBytes;
        if (entry.day >= prevMonthStart && entry.day <= prevMonthEnd) prevMonthTotal += dayBytes;
    }

    const observedSpanDays = earliestDay ? countDaysInclusive(earliestDay, today) : 0;
    const averageOver = (total: number, windowDays: number) =>
        total > 0 && observedSpanDays > 0
            ? total / Math.min(windowDays, observedSpanDays)
            : undefined;

    return {
        today: buildRangeSummary(todayTotal, undefined, yesterdayTotal),
        week: buildRangeSummary(
            weekTotal,
            averageOver(weekTotal, 7),
            observedSpanDays >= 14 ? prevWeekTotal : undefined,
        ),
        month: buildRangeSummary(
            monthTotal,
            averageOver(monthTotal, 30),
            observedSpanDays >= 60 ? prevMonthTotal : undefined,
        ),
        lifetime: buildRangeSummary(lifetimeTotal, averageOver(lifetimeTotal, Infinity)),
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
