import type { PlatformId, VideoKey } from "@app-types/types";
import {
    isExpectedMediaEstimateError,
    isMediaEstimateError,
    MediaEstimateError,
    type MediaEstimateErrorCode,
} from "@shared/domain/mediaEstimateError";
import {
    buildPlatformVideoUrl,
    isVideoKey,
    type ParsedPlatformMedia,
    parsePlatformMediaUrl,
    parseVideoKey,
    toVideoKey,
} from "@shared/domain/platformUrl";
import { getMetadataRefreshReason } from "@shared/domain/videoMetadataPolicy";
import CONFIG from "@shared/utils/constants";
import { getLastNDays } from "@shared/utils/dateUtils";

import {
    addVideoMetadata,
    getVideoMetadataByVideoKey,
    getWatchHistoryByDate,
    type VideoMetadata,
} from "@/db";

import { fetchPlatformMetadata } from "../platforms";

const METADATA_BACKFILL_CONCURRENCY = 3;
const METADATA_BACKFILL_MAX_ITEMS = 20;
const METADATA_BACKFILL_WINDOW_DAYS = 7;
export const METADATA_RETRY_BASE_MS = 60_000;
const METADATA_RETRY_MAX_MS = 60 * 60 * 1000;
export const METADATA_RATE_LIMIT_COOLDOWN_MS = 5 * 60 * 1000;

const PERMANENT_METADATA_ERROR_CODES: ReadonlySet<MediaEstimateErrorCode> = new Set([
    "unavailable",
    "members_only",
    "geo_blocked",
    "sign_in_required",
    "restricted_content",
    "unsupported_url",
    "no_formats",
]);

interface MetadataRefreshOutcome {
    updated: boolean;
    error?: unknown;
}

type RetryBackoffEntry = {
    attempts: number;
    nextRetryAt: number;
};

export type BackfillMetadataResult = {
    attempted: number;
    updated: number;
    failed: number;
};

interface InFlightRefresh {
    promise: Promise<void>;
    outcome: Promise<MetadataRefreshOutcome>;
}

const inFlightMetadata = new Map<VideoKey, InFlightRefresh>();
const retryBackoff = new Map<VideoKey, RetryBackoffEntry>();
const platformRateLimitedUntil = new Map<PlatformId, number>();

export function resetMetadataRetryState(): void {
    retryBackoff.clear();
    platformRateLimitedUntil.clear();
    inFlightMetadata.clear();
}

export function recordVideoMetadata(
    media: ParsedPlatformMedia,
    url: string,
    options?: { timeoutMs?: number; now?: number },
): Promise<void> {
    const videoKey = toVideoKey(media.platform, media.mediaId);
    const timeoutMs = options?.timeoutMs ?? CONFIG.FETCH_HTML_TIMEOUT;
    const now = options?.now ?? Date.now();

    return startSingleFlightRefresh(videoKey, () =>
        refreshVideoMetadata(videoKey, media, url, timeoutMs, now),
    ).promise;
}

function startSingleFlightRefresh(
    videoKey: VideoKey,
    run: () => Promise<MetadataRefreshOutcome>,
): InFlightRefresh {
    const pending = inFlightMetadata.get(videoKey);
    if (pending) return pending;

    const outcome = run()
        .catch((err: unknown): MetadataRefreshOutcome => {
            if (!isExpectedMediaEstimateError(err)) {
                console.error(`Failed to refresh ${videoKey} metadata:`, err);
            }
            return { updated: false, error: err };
        })
        .finally(() => {
            inFlightMetadata.delete(videoKey);
        });

    const entry: InFlightRefresh = { outcome, promise: outcome.then(() => undefined) };
    inFlightMetadata.set(videoKey, entry);
    return entry;
}

async function fetchPageHtml(url: string, timeoutMs: number): Promise<string | undefined> {
    const res = await fetch(url, {
        credentials: "include",
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 429) {
        throw new MediaEstimateError("rate_limited", "Rate limited while fetching page HTML", {
            status: res.status,
        });
    }
    if (!res.ok) return undefined;
    return await res.text();
}

async function refreshVideoMetadata(
    videoKey: VideoKey,
    media: ParsedPlatformMedia,
    url: string,
    timeoutMs: number,
    now: number,
    existingOverride?: VideoMetadata,
): Promise<MetadataRefreshOutcome> {
    const existing = existingOverride ?? (await getVideoMetadataByVideoKey(videoKey));
    if (getMetadataRefreshReason(existing, now) === undefined) return { updated: false };

    const metadata = await fetchPlatformMetadata(
        media,
        url,
        (targetUrl) => fetchPageHtml(targetUrl, timeoutMs),
        { requirePageMetadata: existing !== undefined },
    );
    if (!metadata) return { updated: false };

    await addVideoMetadata({ ...metadata, fetchedAt: now });
    retryBackoff.delete(videoKey);
    return { updated: true };
}

function resolveBackfillTarget(
    videoKey: VideoKey,
    existing: VideoMetadata | undefined,
): { media: ParsedPlatformMedia; url: string } | undefined {
    if (existing?.url) {
        const matched = parsePlatformMediaUrl(existing.url);
        if (matched) return { media: matched.parsed, url: existing.url };
    }

    const { platform, mediaId } = parseVideoKey(videoKey);
    const url = buildPlatformVideoUrl(
        platform,
        mediaId,
        existing?.contentType,
        existing?.channelName || undefined,
    );
    const matched = parsePlatformMediaUrl(url);
    if (!matched) return undefined;

    return { media: matched.parsed, url: matched.canonicalUrl };
}

function dedupeValidVideoKeys(keys: readonly string[]): VideoKey[] {
    return [...new Set(keys.filter(isVideoKey))];
}

async function collectRecentWatchHistoryKeys(): Promise<VideoKey[]> {
    const history = await getWatchHistoryByDate(getLastNDays(METADATA_BACKFILL_WINDOW_DAYS));
    const ordered = history
        .toSorted((a, b) => b.day.localeCompare(a.day))
        .flatMap((entry) =>
            Object.entries(entry.videos)
                .toSorted(([, a], [, b]) => b - a)
                .map(([key]) => key),
        );
    return dedupeValidVideoKeys(ordered);
}

function recordRefreshFailure(
    videoKey: VideoKey,
    platform: PlatformId,
    error: unknown,
    now: number,
): void {
    const previous = retryBackoff.get(videoKey);
    const attempts = previous?.attempts ?? 0;

    let nextRetryAt: number;
    if (isMediaEstimateError(error) && error.code === "rate_limited") {
        const cooldownUntil = now + METADATA_RATE_LIMIT_COOLDOWN_MS;
        platformRateLimitedUntil.set(platform, cooldownUntil);
        nextRetryAt = Math.max(cooldownUntil, previous?.nextRetryAt ?? 0);
    } else if (isMediaEstimateError(error) && PERMANENT_METADATA_ERROR_CODES.has(error.code)) {
        nextRetryAt = now + METADATA_RETRY_MAX_MS;
    } else {
        nextRetryAt = now + Math.min(METADATA_RETRY_BASE_MS * 2 ** attempts, METADATA_RETRY_MAX_MS);
    }

    retryBackoff.set(videoKey, { attempts: attempts + 1, nextRetryAt });
}

function isPlatformRateLimited(platform: PlatformId, now: number): boolean {
    const until = platformRateLimitedUntil.get(platform);
    return until !== undefined && until > now;
}

export async function backfillWatchHistoryMetadata(options?: {
    videoKeys?: readonly VideoKey[];
    now?: number;
    timeoutMs?: number;
    maxItems?: number;
}): Promise<BackfillMetadataResult> {
    const result: BackfillMetadataResult = { attempted: 0, updated: 0, failed: 0 };

    if (typeof navigator !== "undefined" && !navigator.onLine) return result;

    const now = options?.now ?? Date.now();
    const timeoutMs = options?.timeoutMs ?? CONFIG.FETCH_HTML_TIMEOUT;
    const maxItems = options?.maxItems ?? METADATA_BACKFILL_MAX_ITEMS;

    const candidateKeys = options?.videoKeys
        ? dedupeValidVideoKeys(options.videoKeys)
        : await collectRecentWatchHistoryKeys();

    if (candidateKeys.length === 0) return result;

    const existingList = await getVideoMetadataByVideoKey(candidateKeys);
    const existingByKey = new Map<VideoKey, VideoMetadata>(
        existingList.map((metadata) => [metadata.videoKey, metadata]),
    );

    const dueKeys: VideoKey[] = [];
    for (const key of candidateKeys) {
        const existing = existingByKey.get(key);
        if (getMetadataRefreshReason(existing, now) === undefined) continue;

        const backoff = retryBackoff.get(key);
        if (backoff && backoff.nextRetryAt > now) continue;

        const { platform } = parseVideoKey(key);
        if (isPlatformRateLimited(platform, now)) continue;

        dueKeys.push(key);
        if (dueKeys.length >= maxItems) break;
    }

    if (dueKeys.length === 0) return result;

    let nextIndex = 0;

    async function worker(): Promise<void> {
        while (nextIndex < dueKeys.length) {
            const key = dueKeys[nextIndex];
            nextIndex += 1;
            if (key === undefined) break;

            const { platform } = parseVideoKey(key);
            // An earlier item in this batch may have just set a rate-limit cooldown.
            if (isPlatformRateLimited(platform, now)) continue;

            result.attempted += 1;

            const existing = existingByKey.get(key);
            const target = resolveBackfillTarget(key, existing);
            if (!target) {
                result.failed += 1;
                recordRefreshFailure(key, platform, undefined, now);
                continue;
            }

            // eslint-disable-next-line no-await-in-loop -- bounded worker processes one item at a time
            const outcome = await startSingleFlightRefresh(key, () =>
                refreshVideoMetadata(key, target.media, target.url, timeoutMs, now, existing),
            ).outcome;

            if (outcome.updated) {
                result.updated += 1;
            } else {
                result.failed += 1;
                recordRefreshFailure(key, platform, outcome.error, now);
            }
        }
    }

    const workerCount = Math.min(METADATA_BACKFILL_CONCURRENCY, dueKeys.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    return result;
}
