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
const FAILURE_COOLDOWN_MS = 10 * 60 * 1000;

/**
 * Per-VideoKey outcome remembered for the service worker's lifetime so counted
 * requests on a platform page don't re-read IndexedDB or refetch the page.
 */
type SettledMetadata = { state: "stored" } | { state: "failed"; retryAt: number };

type RecordOptions = { timeoutMs?: number; force?: boolean };

async function fetchPageHtml(url: string, timeoutMs: number): Promise<string | undefined> {
    const res = await fetch(url, {
        credentials: "include",
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return undefined;
    return await res.text();
}

async function recordOnce(
    videoKey: VideoKey,
    media: ParsedPlatformMedia,
    url: string,
    timeoutMs: number,
    force = false,
): Promise<SettledMetadata["state"]> {
    let hasRow = false;
    try {
        const existing = await getVideoMetadataByVideoKey(videoKey);
        hasRow = existing !== undefined;
        if (existing && (!force || !isMetadataMissingOrInvalid(existing))) return "stored";

        const metadata = await fetchPlatformMetadata(media, url, (targetUrl) =>
            fetchPageHtml(targetUrl, timeoutMs),
        );
        if (!metadata) return hasRow ? "stored" : "failed";
        if (existing && isMetadataMissingOrInvalid(metadata)) return "stored";

        await addVideoMetadata(metadata);
        return "stored";
    } catch (err) {
        if (!isExpectedMediaEstimateError(err)) {
            console.error(`Failed to record ${media.platform} metadata:`, err);
        }
        return hasRow ? "stored" : "failed";
    }
}

export function createVideoMetadataRecorder({
    now = Date.now,
    cooldownMs = FAILURE_COOLDOWN_MS,
}: { now?: () => number; cooldownMs?: number } = {}) {
    const inFlight = new Map<VideoKey, Promise<void>>();
    const settled = new Map<VideoKey, SettledMetadata>();

    function isSettled(videoKey: VideoKey): boolean {
        const entry = settled.get(videoKey);
        return entry?.state === "stored" || (entry?.state === "failed" && now() < entry.retryAt);
    }

    /** `force` (backfill) re-reads IndexedDB and bypasses the failure cooldown. */
    function record(
        media: ParsedPlatformMedia,
        url: string,
        options?: RecordOptions,
    ): Promise<void> {
        const videoKey = toVideoKey(media.platform, media.mediaId);
        const pending = inFlight.get(videoKey);
        if (pending) return pending;
        if (!options?.force && isSettled(videoKey)) return Promise.resolve();

        const timeoutMs = options?.timeoutMs ?? CONFIG.FETCH_HTML_TIMEOUT;
        const task = (async () => {
            try {
                const outcome = await recordOnce(videoKey, media, url, timeoutMs, options?.force);
                settled.set(
                    videoKey,
                    outcome === "stored"
                        ? { state: "stored" }
                        : { state: "failed", retryAt: now() + cooldownMs },
                );
            } finally {
                inFlight.delete(videoKey);
            }
        })();
        inFlight.set(videoKey, task);
        return task;
    }

    async function backfill(
        videoKeys: readonly VideoKey[],
        options?: { timeoutMs?: number },
    ): Promise<null> {
        const uniqueKeys = [...new Set(videoKeys.filter(isVideoKey))];
        if (uniqueKeys.length === 0) return null;

        const existingList = await getVideoMetadataByVideoKey(uniqueKeys);
        const existingByKey = new Map(
            existingList.map((metadata) => [metadata.videoKey, metadata]),
        );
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
                await record(target.media, target.url, {
                    timeoutMs: options?.timeoutMs,
                    force: true,
                });
            }
        }

        await Promise.all(
            Array.from({ length: Math.min(BACKFILL_CONCURRENCY, keysToFix.length) }, () =>
                worker(),
            ),
        );
        return null;
    }

    return { record, backfill };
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

type VideoMetadataRecorder = ReturnType<typeof createVideoMetadataRecorder>;

let defaultRecorder = createVideoMetadataRecorder();

export const recordVideoMetadata: VideoMetadataRecorder["record"] = (...args) =>
    defaultRecorder.record(...args);
export const backfillVideoMetadata: VideoMetadataRecorder["backfill"] = (...args) =>
    defaultRecorder.backfill(...args);

/**
 * Test isolation hook called from `src/tests/setup.ts`. Swaps the recorder instead of
 * clearing it so a fetch still in flight can't write its outcome into the next test.
 */
export function resetVideoMetadataRecorder(): void {
    defaultRecorder = createVideoMetadataRecorder();
}
