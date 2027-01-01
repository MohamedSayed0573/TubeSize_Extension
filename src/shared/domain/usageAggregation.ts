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

/** A total in two parts: what was received and what was sent. */
export interface TrafficSplit {
    downloadedBytes: number;
    uploadedBytes: number;
    /** The first day the two parts cover, when the total also covers earlier days. */
    since?: DateKey;
}

export interface SiteDailyUsageReport {
    totalBytes: number;
    split?: TrafficSplit;
    days: SiteDailyUsageEntry[];
}

export interface RangeUsageSummary {
    totalBytes: number;
    split?: TrafficSplit;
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

/**
 * Splits the usage recorded after the last day without `uploads`, so that one start date describes
 * it. Undefined when there is none. A day after today comes from a clock that was wrong, and must
 * not hide the split until then.
 */
export function splitTraffic(
    usage: readonly SiteUsage[],
    today: DateKey,
    matchOrigin: (origin: Origin) => boolean = () => true,
): TrafficSplit | undefined {
    const sumMatching = (bytesByOrigin: Readonly<Record<Origin, number>>) => {
        let total = 0;
        for (const [origin, bytes] of typedEntries(bytesByOrigin)) {
            if (matchOrigin(origin)) total += bytes;
        }
        return total;
    };

    const days = usage
        .map(({ day, usage: origins, uploads }) => ({
            day,
            bytes: sumMatching(origins),
            uploadedBytes: uploads && sumMatching(uploads),
        }))
        .filter(({ bytes }) => bytes > 0)
        .toSorted((a, b) => a.day.localeCompare(b.day));
    const lastUnsplitIndex = days.findLastIndex(
        ({ day, uploadedBytes }) => day <= today && uploadedBytes === undefined,
    );
    const splitDays = days
        .slice(lastUnsplitIndex + 1)
        .filter(({ uploadedBytes }) => uploadedBytes !== undefined);
    const [firstDay] = splitDays;
    if (!firstDay) return undefined;

    let downloadedBytes = 0;
    let uploadedBytes = 0;
    for (const day of splitDays) {
        const uploaded = day.uploadedBytes ?? 0;
        uploadedBytes += uploaded;
        downloadedBytes += day.bytes - uploaded;
    }
    return {
        downloadedBytes,
        uploadedBytes,
        since: splitDays.length < days.length ? firstDay.day : undefined,
    };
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
    const splitFrom = (start: DateKey) =>
        splitTraffic(
            usage.filter(({ day }) => day >= start && day <= today),
            today,
        );

    return {
        today: { totalBytes: todayTotal, split: splitFrom(today) },
        week: { ...summarize(weekTotal, 7), split: splitFrom(weekStart) },
        month: { ...summarize(monthTotal, 30), split: splitFrom(monthStart) },
        lifetime: { ...summarize(lifetimeTotal, Infinity), split: splitTraffic(usage, today) },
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
    today: DateKey,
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
    return {
        totalBytes,
        split: splitTraffic(allUsage, today, (origin) => getSiteKey(origin) === siteKey),
        days,
    };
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
