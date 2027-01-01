import type {
    DateKey,
    Origin,
    PlatformId,
    SiteKey,
    UsageRange,
    VideoContentType,
    VideoKey,
} from "@app-types/types";
import { countDaysInclusive, getLastNDays, shiftDateKey } from "@shared/utils/dateUtils";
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
    origin: Origin | undefined;
    totalBytes: number;
    days: SiteDailyUsageEntry[];
}

export interface RangeUsageSummary {
    totalBytes: number;
    dailyAverageBytes?: number;
}

interface PngExportDay {
    date: DateKey;
    bytes: number;
}

export interface PngExportReport {
    days: PngExportDay[];
    totalBytes: number;
    dailyAverageBytes: number;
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

const LEGACY_TWITCH_CHANNEL_SENTINEL = "Twitch Channel";

export function isMetadataMissingOrInvalid(
    metadata: { title?: string; thumbnailUrl?: string; channelName?: string } | undefined,
): boolean {
    return (
        !metadata?.title?.trim() ||
        !metadata.thumbnailUrl?.trim() ||
        metadata.channelName === LEGACY_TWITCH_CHANNEL_SENTINEL
    );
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

export function summarizeRangeUsage(
    usage: readonly SiteUsage[],
    today: DateKey,
): Record<UsageRange, RangeUsageSummary> {
    if (usage.length === 0) {
        return {
            today: { totalBytes: 0 },
            week: { totalBytes: 0 },
            month: { totalBytes: 0 },
            lifetime: { totalBytes: 0 },
        };
    }

    const weekStart = shiftDateKey(today, -6);
    const monthStart = shiftDateKey(today, -29);

    let todayTotal = 0;
    let weekTotal = 0;
    let monthTotal = 0;
    let lifetimeTotal = 0;
    let earliestDay: DateKey | undefined;

    for (const entry of usage) {
        const dayBytes = sumOriginBytes(entry.usage);
        lifetimeTotal += dayBytes;

        if (entry.day <= today && (!earliestDay || entry.day < earliestDay)) {
            earliestDay = entry.day;
        }
        if (entry.day === today) todayTotal += dayBytes;
        if (entry.day >= weekStart && entry.day <= today) weekTotal += dayBytes;
        if (entry.day >= monthStart && entry.day <= today) monthTotal += dayBytes;
    }

    const observedSpanDays = earliestDay ? countDaysInclusive(earliestDay, today) : 0;
    const summarize = (totalBytes: number, windowDays: number): RangeUsageSummary =>
        totalBytes > 0 && observedSpanDays > 0
            ? { totalBytes, dailyAverageBytes: totalBytes / Math.min(windowDays, observedSpanDays) }
            : { totalBytes };

    return {
        today: { totalBytes: todayTotal },
        week: summarize(weekTotal, 7),
        month: summarize(monthTotal, 30),
        lifetime: summarize(lifetimeTotal, Infinity),
    };
}

const PNG_EXPORT_DAY_COUNT = 30;

export function buildPngExportReport(
    usage: readonly SiteUsage[],
    today: DateKey,
): PngExportReport | undefined {
    const { totalBytes, dailyAverageBytes } = summarizeRangeUsage(usage, today).month;
    if (dailyAverageBytes === undefined) return undefined;

    const bytesByDay = new Map<DateKey, number>();
    for (const entry of usage) {
        bytesByDay.set(entry.day, (bytesByDay.get(entry.day) ?? 0) + sumOriginBytes(entry.usage));
    }

    const days = getLastNDays(PNG_EXPORT_DAY_COUNT, today)
        .toReversed()
        .map((date) => ({ date, bytes: bytesByDay.get(date) ?? 0 }));

    let busiestDay = days[0]!;
    for (const day of days) {
        if (day.bytes >= busiestDay.bytes) busiestDay = day;
    }

    return { days, totalBytes, dailyAverageBytes, busiestDay };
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
    let siteOrigin: Origin | undefined;

    for (const { day, usage } of allUsage) {
        let dayBytes = 0;
        for (const [origin, bytes] of typedEntries(usage)) {
            if (getSiteKey(origin) === siteKey) {
                dayBytes += bytes;
                siteOrigin ??= origin;
            }
        }

        if (dayBytes > 0) {
            days.push({ day, bytes: dayBytes });
            totalBytes += dayBytes;
        }
    }

    return { origin: siteOrigin, totalBytes, days };
}

/** Every day from the first one with usage through `today`, oldest first, with 0 for the days without any. */
export function fillDailyUsage(
    days: readonly SiteDailyUsageEntry[],
    today: DateKey,
): SiteDailyUsageEntry[] {
    const bytesByDay = new Map(days.map(({ day, bytes }) => [day, bytes]));
    const sortedDays = [...bytesByDay.keys(), today].toSorted();
    const [firstDay, lastDay] = [sortedDays[0]!, sortedDays.at(-1)!];

    return getLastNDays(countDaysInclusive(firstDay, lastDay), lastDay)
        .toReversed()
        .map((day) => ({ day, bytes: bytesByDay.get(day) ?? 0 }));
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
