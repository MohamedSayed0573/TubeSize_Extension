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

/** Placeholder older builds stored when a Twitch VOD page named no channel login. */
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
