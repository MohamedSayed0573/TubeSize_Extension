import type { VideoKey } from "@app-types/types";
import { isExpectedMediaEstimateError } from "@shared/domain/mediaEstimateError";
import {
    buildPlatformVideoUrl,
    isVideoKey,
    type ParsedPlatformMedia,
    parsePlatformMediaUrl,
    parseVideoKey,
    toVideoKey,
} from "@shared/domain/platformUrl";
import { isMetadataMissingOrInvalid } from "@shared/domain/usageAggregation";
import CONFIG from "@shared/utils/constants";

import { addVideoMetadata, getVideoMetadataByVideoKey, type VideoMetadata } from "@/db";

import { fetchPlatformMetadata } from "../platforms";

const BACKFILL_CONCURRENCY = 3;

const inFlightMetadata = new Map<VideoKey, Promise<void>>();

export function recordVideoMetadata(
    media: ParsedPlatformMedia,
    url: string,
    options?: { timeoutMs?: number; force?: boolean },
): Promise<void> {
    const videoKey = toVideoKey(media.platform, media.mediaId);
    const pending = inFlightMetadata.get(videoKey);
    if (pending) return pending;

    const timeoutMs = options?.timeoutMs ?? CONFIG.FETCH_HTML_TIMEOUT;
    const task = recordVideoMetadataOnce(videoKey, media, url, timeoutMs, options?.force).finally(
        () => {
            inFlightMetadata.delete(videoKey);
        },
    );
    inFlightMetadata.set(videoKey, task);
    return task;
}

async function fetchPageHtml(url: string, timeoutMs: number): Promise<string | undefined> {
    const res = await fetch(url, {
        credentials: "include",
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return undefined;
    return await res.text();
}

async function recordVideoMetadataOnce(
    videoKey: VideoKey,
    media: ParsedPlatformMedia,
    url: string,
    timeoutMs: number,
    force = false,
): Promise<void> {
    try {
        const existing = await getVideoMetadataByVideoKey(videoKey);
        if (existing && (!force || !isMetadataMissingOrInvalid(existing))) return;

        const metadata = await fetchPlatformMetadata(media, url, (targetUrl) =>
            fetchPageHtml(targetUrl, timeoutMs),
        );
        if (!metadata) return;
        if (existing && isMetadataMissingOrInvalid(metadata)) return;

        await addVideoMetadata(metadata);
    } catch (err) {
        if (isExpectedMediaEstimateError(err)) return;
        console.error(`Failed to record ${media.platform} metadata:`, err);
    }
}

function resolveBackfillTarget(
    videoKey: VideoKey,
    existing: VideoMetadata | undefined,
): { media: ParsedPlatformMedia; url: string } | undefined {
    const { platform, mediaId } = parseVideoKey(videoKey);
    // Keep the requested mediaId so a legacy key (e.g. `twitch:Shroud`, from
    // before Twitch channels were lowercased) is repaired under that same key.
    if (existing?.url) {
        const matched = parsePlatformMediaUrl(existing.url);
        if (matched) return { media: { ...matched.parsed, mediaId }, url: existing.url };
    }

    const url = buildPlatformVideoUrl(
        platform,
        mediaId,
        existing?.contentType,
        existing?.channelName || undefined,
    );
    const matched = parsePlatformMediaUrl(url);
    return matched
        ? { media: { ...matched.parsed, mediaId }, url: matched.canonicalUrl }
        : undefined;
}

export async function backfillVideoMetadata(
    videoKeys: readonly VideoKey[],
    options?: { timeoutMs?: number },
): Promise<null> {
    const uniqueKeys = [...new Set(videoKeys.filter(isVideoKey))];
    if (uniqueKeys.length === 0) return null;

    const existingList = await getVideoMetadataByVideoKey(uniqueKeys);
    const existingByKey = new Map(existingList.map((metadata) => [metadata.videoKey, metadata]));
    const keysToFix = uniqueKeys.filter((key) =>
        isMetadataMissingOrInvalid(existingByKey.get(key)),
    );
    if (keysToFix.length === 0) return null;

    let nextIndex = 0;
    async function worker(): Promise<void> {
        while (nextIndex < keysToFix.length) {
            const key = keysToFix[nextIndex];
            nextIndex += 1;
            if (!key) break;

            const target = resolveBackfillTarget(key, existingByKey.get(key));
            if (!target) continue;

            // eslint-disable-next-line no-await-in-loop -- bounded worker processes one item at a time
            await recordVideoMetadata(target.media, target.url, {
                timeoutMs: options?.timeoutMs,
                force: true,
            });
        }
    }

    await Promise.all(
        Array.from({ length: Math.min(BACKFILL_CONCURRENCY, keysToFix.length) }, () => worker()),
    );
    return null;
}
