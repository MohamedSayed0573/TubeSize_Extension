import type { PlatformId, VideoContentType, VideoKey } from "@app-types/types";
import CONFIG from "@shared/utils/constants";

import { toVideoKey } from "./platformUrl";
import type { PlatformWatchRow } from "./usageAggregation";

export const LIVE_METADATA_REFRESH_MS = CONFIG.LIVE_CACHE_TTL * 1000;

export type MetadataRefreshReason = "missing" | "stale_live";

export interface MetadataFreshness {
    title?: string;
    contentType?: VideoContentType;
    fetchedAt?: number;
}

export function getMetadataRefreshReason(
    metadata: MetadataFreshness | undefined,
    now: number = Date.now(),
): MetadataRefreshReason | undefined {
    if (!metadata || !metadata.title) return "missing";

    if (
        metadata.contentType === "live" &&
        (metadata.fetchedAt === undefined || now - metadata.fetchedAt >= LIVE_METADATA_REFRESH_MS)
    ) {
        return "stale_live";
    }

    return undefined;
}

export function collectBackfillVideoKeys(
    platform: PlatformId,
    rows: readonly PlatformWatchRow[],
    now: number = Date.now(),
): VideoKey[] {
    const keys = new Set<VideoKey>();
    for (const row of rows) {
        if (getMetadataRefreshReason(row, now) === undefined) continue;
        keys.add(toVideoKey(platform, row.mediaId));
    }
    return [...keys];
}
