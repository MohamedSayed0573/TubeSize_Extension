import type { Origin, VideoKey } from "@app-types/types";
import { toOrigin } from "@lib/domain";
import {
    parseEmbeddedPlatformUrl,
    type ParsedPlatformMedia,
    parsePlatformUrl,
    toVideoKey,
} from "@lib/platformUrl";
import { typedEntries } from "@lib/utils";
import { recordVideoMetadata } from "@lib/videoMetadata";

import { refreshUsageBadge } from "@/badge";
import {
    type DownloadCommitBatch,
    MAX_SAFE_BYTES,
    addSafeBytes,
    addSiteUsage,
    addWatchHistory,
    commitDownloadProgress,
} from "@/db";

import type { BackgroundTrackingPolicy } from "./trackingPolicy";

export const USAGE_FLUSH_INTERVAL_MS = 3000;

interface UsageSnapshot {
    origins: Record<Origin, number>;
    videos: Record<VideoKey, number>;
}

export interface UsageIngestionDeps {
    writeSiteUsage?: (siteUsage: Record<Origin, number>) => Promise<void>;
    writeWatchHistory?: (watchHistory: Record<VideoKey, number>) => Promise<void>;
    refreshBadge?: () => Promise<void>;
    recordMetadata?: (media: ParsedPlatformMedia, url: string) => Promise<void>;
    commitDownloadProgress?: (batch: DownloadCommitBatch) => Promise<void>;
    trackingPolicy?: Pick<BackgroundTrackingPolicy, "ensureLoaded" | "evaluate">;
}

export interface UsageIngestion {
    readonly hasPendingUsage: boolean;
    bufferTabUsage(tabUrl: string, bytes: number, frameUrl?: string): boolean;
    recordTabUsage(tabUrl: string, bytes: number, frameUrl?: string): Promise<boolean>;
    commitDownloadBatch(
        batch: DownloadCommitBatch,
        shouldRefreshBadge?: () => boolean,
    ): Promise<boolean>;
    flush(): Promise<void>;
    startAutoFlush(): () => void;
}

export function isExtensionUrl(url: string | undefined): boolean {
    return !!url && (url.startsWith("chrome-extension://") || url.startsWith("moz-extension://"));
}

function resolvePlatformMedia(
    tabUrl: string,
    frameUrl?: string,
): { media: ParsedPlatformMedia; url: string } | undefined {
    const tabParsed = parsePlatformUrl(tabUrl);
    if (tabParsed?.kind === "media") {
        return { media: tabParsed, url: tabUrl };
    }

    if (frameUrl) {
        const frameParsed = parsePlatformUrl(frameUrl);
        if (frameParsed?.kind === "media") {
            return { media: frameParsed, url: frameUrl };
        }
        const embedded = parseEmbeddedPlatformUrl(frameUrl);
        if (embedded) {
            return { media: embedded.parsed, url: embedded.canonicalUrl };
        }
    }

    return undefined;
}

export function createUsageIngestion(deps: UsageIngestionDeps = {}): UsageIngestion {
    const writeSiteUsage = deps.writeSiteUsage ?? addSiteUsage;
    const writeWatchHistory = deps.writeWatchHistory ?? addWatchHistory;
    const refreshBadge = deps.refreshBadge ?? refreshUsageBadge;
    const recordMetadata = deps.recordMetadata ?? recordVideoMetadata;
    const commitDownload = deps.commitDownloadProgress ?? commitDownloadProgress;
    const trackingPolicy = deps.trackingPolicy;

    let origins: Record<Origin, number> = {};
    let videos: Record<VideoKey, number> = {};
    let timerId: ReturnType<typeof setInterval> | undefined;

    function drain(): UsageSnapshot {
        const snapshot = { origins, videos };
        origins = {};
        videos = {};
        return snapshot;
    }

    function restore(snapshot: UsageSnapshot) {
        for (const [origin, bytes] of typedEntries(snapshot.origins)) {
            origins[origin] = addSafeBytes(origins[origin] ?? 0, bytes);
        }

        for (const [videoKey, bytes] of typedEntries(snapshot.videos)) {
            videos[videoKey] = addSafeBytes(videos[videoKey] ?? 0, bytes);
        }
    }

    async function flush(): Promise<void> {
        const hasOrigins = Object.keys(origins).length > 0;
        const hasVideos = Object.keys(videos).length > 0;
        if (!hasOrigins && !hasVideos) return;

        const snapshot = drain();

        if (hasOrigins) {
            try {
                await writeSiteUsage(snapshot.origins);
            } catch (err) {
                restore(snapshot);
                throw err;
            }
        }

        if (hasVideos) {
            try {
                await writeWatchHistory(snapshot.videos);
            } catch (err) {
                restore({ origins: {}, videos: snapshot.videos });
                if (hasOrigins) {
                    try {
                        await refreshBadge();
                    } catch (badgeErr) {
                        console.error("Failed to refresh usage badge:", badgeErr);
                    }
                }
                throw err;
            }
        }

        if (hasOrigins) {
            await refreshBadge();
        }
    }

    function bufferTabUsage(tabUrl: string, bytes: number, frameUrl?: string): boolean {
        if (!Number.isFinite(bytes) || bytes <= 0 || bytes > MAX_SAFE_BYTES) return false;
        if (isExtensionUrl(tabUrl) || isExtensionUrl(frameUrl)) return false;

        const origin = toOrigin(tabUrl);
        if (!origin) return false;

        if (trackingPolicy && trackingPolicy.evaluate(origin).status !== "track") {
            return false;
        }

        origins[origin] = addSafeBytes(origins[origin] ?? 0, bytes);

        try {
            const matched = resolvePlatformMedia(tabUrl, frameUrl);
            if (
                matched &&
                (!trackingPolicy || trackingPolicy.evaluate(matched.url).status === "track")
            ) {
                const videoKey = toVideoKey(matched.media.platform, matched.media.mediaId);
                videos[videoKey] = addSafeBytes(videos[videoKey] ?? 0, bytes);
                void recordMetadata(matched.media, matched.url);
            }
        } catch (err) {
            console.error("Failed to attribute usage to a video:", err);
        }

        return true;
    }

    async function recordTabUsage(
        tabUrl: string,
        bytes: number,
        frameUrl?: string,
    ): Promise<boolean> {
        await trackingPolicy?.ensureLoaded();
        if (!bufferTabUsage(tabUrl, bytes, frameUrl)) return false;
        await flush();
        return true;
    }

    async function commitDownloadBatch(
        batch: DownloadCommitBatch,
        shouldRefreshBadge?: () => boolean,
    ): Promise<boolean> {
        const hasUsage = Object.keys(batch.usage).length > 0;
        if (!hasUsage && batch.upserts.length === 0 && batch.deletes.length === 0) {
            return true;
        }

        try {
            await commitDownload(batch);
        } catch (err) {
            console.error("Failed to commit download progress:", err);
            return false;
        }

        if (hasUsage && (shouldRefreshBadge?.() ?? true)) {
            try {
                await refreshBadge();
            } catch (err) {
                console.error("Failed to refresh usage badge:", err);
            }
        }
        return true;
    }

    function stopAutoFlush() {
        if (timerId === undefined) return;
        clearInterval(timerId);
        timerId = undefined;
    }

    function startAutoFlush(): () => void {
        if (timerId !== undefined) return stopAutoFlush;

        timerId = setInterval(() => {
            void flush().catch((err: unknown) => {
                console.error("Failed to flush usage:", err);
            });
        }, USAGE_FLUSH_INTERVAL_MS);

        return stopAutoFlush;
    }

    return {
        get hasPendingUsage() {
            return Object.keys(origins).length > 0 || Object.keys(videos).length > 0;
        },
        bufferTabUsage,
        recordTabUsage,
        commitDownloadBatch,
        flush,
        startAutoFlush,
    };
}
