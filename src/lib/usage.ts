import type {
    DateKey,
    Origin,
    PlatformId,
    SiteKey,
    UsageRange,
    UsageScope,
    VideoContentType,
    VideoKey,
} from "@app-types/types";

import { refreshUsageBadge } from "@/badge";
import {
    clearDatabaseData,
    getAllSiteUsage,
    getAllWatchHistory,
    getSiteUsage,
    getSiteUsageByDate,
    getSiteUsageByDateRange,
    getVideoMetadataByVideoKey,
    getWatchHistoryByDate,
    getWatchHistoryByDateRange,
    setAllSiteUsage,
    type SiteUsage,
    type VideoMetadata,
    type WatchHistory,
} from "@/db";

import {
    countDaysInclusive,
    getDateKey,
    getLastNDays,
    isValidDateKey,
    shiftDateKey,
} from "./dateUtils";
import { getSiteKey, isOrigin, sumBySite, type SiteUsageTotal } from "./domain";
import { parseVideoKey } from "./platformUrl";
import { typedEntries } from "./utils";

type DayKeyQuery =
    | { kind: "all" }
    | { kind: "days"; days: DateKey[] }
    | { kind: "between"; from: DateKey; to: DateKey };

export interface RangeUsageSummary {
    totalBytes: number;
    dailyAverageBytes?: number;
    trendPercent?: number;
}

export interface TodayUsageSummary {
    totalBytes: number;
    siteBytes: number;
}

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

function scopeToDateKey(scope: UsageScope): DayKeyQuery {
    if (scope.type === "date") return { kind: "days", days: [scope.date] };
    if (scope.type === "custom") return { kind: "between", from: scope.from, to: scope.to };
    if (scope.range === "lifetime") return { kind: "all" };
    if (scope.range === "today") return { kind: "days", days: getLastNDays(1) };
    if (scope.range === "week") return { kind: "days", days: getLastNDays(7) };
    return { kind: "days", days: getLastNDays(30) };
}

function sumOriginBytes(origins: Readonly<Record<Origin, number>>): number {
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

export async function getScopedSiteUsage(scope?: UsageScope): Promise<SiteUsage[]> {
    if (!scope) return await getAllSiteUsage();

    const dateKey = scopeToDateKey(scope);
    if (dateKey.kind === "all") return await getAllSiteUsage();
    if (dateKey.kind === "between") {
        return await getSiteUsageByDateRange(dateKey.from, dateKey.to);
    }

    return await getSiteUsageByDate(dateKey.days);
}

async function getScopedWatchHistory(scope?: UsageScope): Promise<WatchHistory[]> {
    if (!scope) return await getAllWatchHistory();

    const dateKey = scopeToDateKey(scope);
    if (dateKey.kind === "all") return await getAllWatchHistory();
    if (dateKey.kind === "between") {
        return await getWatchHistoryByDateRange(dateKey.from, dateKey.to);
    }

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

    return {
        today: buildRangeSummary(
            todayTotal,
            undefined,
            yesterdayTotal > 0 ? yesterdayTotal : undefined,
        ),
        week: buildRangeSummary(
            weekTotal,
            weekTotal > 0 && observedSpanDays > 0
                ? weekTotal / Math.min(7, observedSpanDays)
                : undefined,
            observedSpanDays >= 14 && prevWeekTotal > 0 ? prevWeekTotal : undefined,
        ),
        month: buildRangeSummary(
            monthTotal,
            monthTotal > 0 && observedSpanDays > 0
                ? monthTotal / Math.min(30, observedSpanDays)
                : undefined,
            observedSpanDays >= 60 && prevMonthTotal > 0 ? prevMonthTotal : undefined,
        ),
        lifetime: buildRangeSummary(
            lifetimeTotal,
            lifetimeTotal > 0 && usage.length > 0 ? lifetimeTotal / usage.length : undefined,
        ),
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

export async function getSiteDailyUsage(siteKey: SiteKey): Promise<SiteDailyUsageReport> {
    const allUsage = await getAllSiteUsage();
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

export async function getPlatformUsageTotals(scope: UsageScope): Promise<PlatformUsageTotal[]> {
    const history = await getScopedWatchHistory(scope);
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
    const { ImportSchema } = await import("./schema");
    const parsed: unknown = JSON.parse(jsonText);
    const result = ImportSchema.safeParse(parsed);
    if (!result.success) {
        throw new Error(result.error.message);
    }

    await setAllSiteUsage(result.data);
    return result.data;
}

export async function clearAllUsage(): Promise<void> {
    await clearDatabaseData();
    await refreshUsageBadge();
}
