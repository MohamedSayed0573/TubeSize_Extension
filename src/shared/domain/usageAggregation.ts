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

export interface SiteUsageSplit extends SiteUsageTotal {
    uploadedBytes: number;
}

export interface SiteDailyUsageEntry {
    day: DateKey;
    bytes: number;
    uploadedBytes: number;
}

export interface SiteDailyUsageReport {
    origin: Origin | undefined;
    totalBytes: number;
    uploadedBytes: number;
    days: SiteDailyUsageEntry[];
}

export interface RangeUsageSummary {
    totalBytes: number;
    uploadedBytes: number;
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

export function sumUploadedBytes(usage: readonly SiteUsage[]): number {
    let total = 0;
    for (const { uploads } of usage) {
        if (uploads) total += sumOriginBytes(uploads);
    }
    return total;
}

export function summarizeRangeUsage(
    usage: readonly SiteUsage[],
    today: DateKey,
): Record<UsageRange, RangeUsageSummary> {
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
    const average = (totalBytes: number, windowDays: number) =>
        totalBytes > 0 && observedSpanDays > 0
            ? { dailyAverageBytes: totalBytes / Math.min(windowDays, observedSpanDays) }
            : {};
    const uploadedSince = (start: DateKey) =>
        sumUploadedBytes(usage.filter(({ day }) => day >= start && day <= today));

    return {
        today: { totalBytes: todayTotal, uploadedBytes: uploadedSince(today) },
        week: {
            totalBytes: weekTotal,
            uploadedBytes: uploadedSince(weekStart),
            ...average(weekTotal, 7),
        },
        month: {
            totalBytes: monthTotal,
            uploadedBytes: uploadedSince(monthStart),
            ...average(monthTotal, 30),
        },
        lifetime: {
            totalBytes: lifetimeTotal,
            uploadedBytes: sumUploadedBytes(usage),
            ...average(lifetimeTotal, Infinity),
        },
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

function mergeDays(
    days: ReadonlyArray<Readonly<Record<Origin, number>> | undefined>,
): Record<Origin, number> {
    const totals: Record<Origin, number> = {};
    for (const day of days) {
        for (const [origin, bytes] of typedEntries(day ?? {})) {
            totals[origin] = (totals[origin] ?? 0) + bytes;
        }
    }
    return totals;
}

export function aggregateSitesUsage(usage: readonly SiteUsage[]): SiteUsageSplit[] {
    const uploadsBySite = sumBySite(mergeDays(usage.map(({ uploads }) => uploads)));

    return Array.from(sumBySite(mergeDays(usage.map((day) => day.usage))).values(), (total) =>
        Object.assign(total, { uploadedBytes: uploadsBySite.get(total.site)?.bytes ?? 0 }),
    ).toSorted((a, b) => b.bytes - a.bytes);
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
    let uploadedBytes = 0;
    let siteOrigin: Origin | undefined;

    for (const { day, usage, uploads } of allUsage) {
        let dayBytes = 0;
        let dayUploadedBytes = 0;
        for (const [origin, bytes] of typedEntries(usage)) {
            if (getSiteKey(origin) === siteKey) {
                dayBytes += bytes;
                dayUploadedBytes += uploads?.[origin] ?? 0;
                siteOrigin ??= origin;
            }
        }

        if (dayBytes > 0) {
            days.push({ day, bytes: dayBytes, uploadedBytes: dayUploadedBytes });
            totalBytes += dayBytes;
            uploadedBytes += dayUploadedBytes;
        }
    }

    days.sort((a, b) => b.bytes - a.bytes);
    return { origin: siteOrigin, totalBytes, uploadedBytes, days };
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
