import type {
    DateKey,
    Origin,
    PlatformId,
    SiteKey,
    Traffic,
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
import { getTotalBytes, readDayTraffic, sumDaysTraffic, sumTraffic } from "./traffic";

export interface DailySiteUsage {
    date: DateKey;
    usage: number;
    sites: SiteUsageTotal[];
}

export interface SiteTraffic {
    site: SiteKey;
    /** The first of the site's origins with usage, for its icon. */
    origin: Origin;
    traffic: Traffic;
}

export interface SiteDailyUsageEntry {
    day: DateKey;
    traffic: Traffic;
}

export interface SiteDailyUsageReport {
    origin: Origin | undefined;
    traffic: Traffic;
    days: SiteDailyUsageEntry[];
}

export interface RangeUsageSummary {
    traffic: Traffic;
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

export function summarizeRangeUsage(
    usage: readonly SiteUsage[],
    today: DateKey,
): Record<UsageRange, RangeUsageSummary> {
    const sumSince = (start: DateKey) =>
        sumDaysTraffic(usage.filter(({ day }) => day >= start && day <= today));

    const firstDay = usage
        .map(({ day }) => day)
        .filter((day) => day <= today)
        .toSorted()[0];
    const observedSpanDays = firstDay ? countDaysInclusive(firstDay, today) : 0;
    const withAverage = (traffic: Traffic, windowDays: number): RangeUsageSummary => {
        const totalBytes = getTotalBytes(traffic);
        return totalBytes > 0 && observedSpanDays > 0
            ? { traffic, dailyAverageBytes: totalBytes / Math.min(windowDays, observedSpanDays) }
            : { traffic };
    };

    return {
        today: { traffic: sumSince(today) },
        week: withAverage(sumSince(shiftDateKey(today, -6)), 7),
        month: withAverage(sumSince(shiftDateKey(today, -29)), 30),
        lifetime: withAverage(sumDaysTraffic(usage), Infinity),
    };
}

const PNG_EXPORT_DAY_COUNT = 30;

export function buildPngExportReport(
    usage: readonly SiteUsage[],
    today: DateKey,
): PngExportReport | undefined {
    const { traffic, dailyAverageBytes } = summarizeRangeUsage(usage, today).month;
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

    return { days, totalBytes: getTotalBytes(traffic), dailyAverageBytes, busiestDay };
}

export function aggregateSitesUsage(usage: readonly SiteUsage[]): SiteTraffic[] {
    // Finding an origin's site is slow, so add up its days first and look it up once.
    const origins = new Map<Origin, Traffic>();
    for (const [origin, traffic] of usage.flatMap(readDayTraffic)) {
        const existing = origins.get(origin);
        origins.set(origin, existing ? sumTraffic([existing, traffic]) : traffic);
    }

    const sites = new Map<SiteKey, SiteTraffic>();
    for (const [origin, traffic] of origins) {
        const site = getSiteKey(origin);
        const existing = sites.get(site);
        if (existing) existing.traffic = sumTraffic([existing.traffic, traffic]);
        else sites.set(site, { site, origin, traffic });
    }
    return [...sites.values()].toSorted(
        (a, b) => getTotalBytes(b.traffic) - getTotalBytes(a.traffic),
    );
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
    let siteOrigin: Origin | undefined;

    for (const entry of allUsage) {
        const matched = readDayTraffic(entry).filter(([origin]) => getSiteKey(origin) === siteKey);
        siteOrigin ??= matched[0]?.[0];
        const traffic = sumTraffic(matched.map(([, originTraffic]) => originTraffic));
        if (getTotalBytes(traffic) > 0) days.push({ day: entry.day, traffic });
    }

    days.sort((a, b) => getTotalBytes(b.traffic) - getTotalBytes(a.traffic));
    return { origin: siteOrigin, traffic: sumTraffic(days.map(({ traffic }) => traffic)), days };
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
