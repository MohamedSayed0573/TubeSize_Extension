import type { VideoKey } from "@app-types/types";
import { isExpectedMediaEstimateError } from "@shared/domain/mediaEstimateError";
import { type ParsedPlatformMedia, toVideoKey } from "@shared/domain/platformUrl";
import CONFIG from "@shared/utils/constants";

import { addVideoMetadata, getVideoMetadataByVideoKey } from "@/db";

import { fetchPlatformMetadata } from "../platforms";

const inFlightMetadata = new Map<VideoKey, Promise<void>>();

export function recordVideoMetadata(
    media: ParsedPlatformMedia,
    url: string,
    options?: { timeoutMs?: number },
): Promise<void> {
    const videoKey = toVideoKey(media.platform, media.mediaId);
    const pending = inFlightMetadata.get(videoKey);
    if (pending) return pending;

    const timeoutMs = options?.timeoutMs ?? CONFIG.FETCH_HTML_TIMEOUT;
    const task = recordVideoMetadataOnce(videoKey, media, url, timeoutMs).finally(() => {
        inFlightMetadata.delete(videoKey);
    });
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
): Promise<void> {
    try {
        const existing = await getVideoMetadataByVideoKey(videoKey);
        if (existing) return;

        const metadata = await fetchPlatformMetadata(media, url, (targetUrl) =>
            fetchPageHtml(targetUrl, timeoutMs),
        );
        if (metadata) {
            await addVideoMetadata(metadata);
        }
    } catch (err) {
        if (isExpectedMediaEstimateError(err)) return;
        console.error(`Failed to record ${media.platform} metadata:`, err);
    }
}
