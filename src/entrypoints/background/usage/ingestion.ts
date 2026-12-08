import type { Origin, VideoKey } from "@app-types/types";
import { toOrigin } from "@lib/domain";
import {
    parseEmbeddedPlatformUrl,
    type ParsedPlatformMedia,
    parsePlatformUrl,
    toVideoKey,
} from "@lib/platformUrl";
import { getTrackingEnabled } from "@lib/trackingPolicy";
import { typedEntries } from "@lib/utils";
import { recordVideoMetadata } from "@lib/videoMetadata";

import { refreshUsageBadge } from "@/badge";
import { MAX_SAFE_BYTES, addSafeBytes, addSiteUsage, addWatchHistory } from "@/db";

export const USAGE_FLUSH_INTERVAL_MS = 3000;
const MAX_USAGE_REPORT_BYTES = 1_000_000_000_000;

interface UsageSnapshot {
    origins: Record<Origin, number>;
    videos: Record<VideoKey, number>;
}

export interface UsageIngestionDeps {
    recordMetadata?: (media: ParsedPlatformMedia, url: string) => Promise<void>;
}

export interface UsageIngestion {
    readonly hasPendingUsage: boolean;
    bufferTabUsage(tabUrl: string, bytes: number, frameUrl?: string): boolean;
    recordTabUsage(tabUrl: string, bytes: number, frameUrl?: string): Promise<boolean>;
    recordSenderUsage(sender: chrome.runtime.MessageSender, bytes: unknown): Promise<null>;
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
    const recordMetadata = deps.recordMetadata ?? recordVideoMetadata;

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
                await addSiteUsage(snapshot.origins);
            } catch (err) {
                restore(snapshot);
                throw err;
            }
        }

        if (hasVideos) {
            try {
                await addWatchHistory(snapshot.videos);
            } catch (err) {
                restore({ origins: {}, videos: snapshot.videos });
                if (hasOrigins) {
                    try {
                        await refreshUsageBadge();
                    } catch (badgeErr) {
                        console.error("Failed to refresh usage badge:", badgeErr);
                    }
                }
                throw err;
            }
        }

        if (hasOrigins) {
            await refreshUsageBadge();
        }
    }

    function bufferTabUsage(tabUrl: string, bytes: number, frameUrl?: string): boolean {
        if (!Number.isFinite(bytes) || bytes <= 0 || bytes > MAX_SAFE_BYTES) return false;
        if (isExtensionUrl(tabUrl) || isExtensionUrl(frameUrl)) return false;

        const origin = toOrigin(tabUrl);
        if (!origin) return false;

        origins[origin] = addSafeBytes(origins[origin] ?? 0, bytes);

        try {
            const matched = resolvePlatformMedia(tabUrl, frameUrl);
            if (matched) {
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
        if (!(await getTrackingEnabled())) return false;
        if (!bufferTabUsage(tabUrl, bytes, frameUrl)) return false;
        await flush();
        return true;
    }

    async function recordSenderUsage(
        sender: chrome.runtime.MessageSender,
        bytes: unknown,
    ): Promise<null> {
        const tabUrl = sender.tab?.url;
        const frameUrl = sender.url;
        if (isExtensionUrl(tabUrl) || isExtensionUrl(frameUrl)) return null;

        const originUrl = tabUrl || frameUrl;
        if (!originUrl) throw new Error("No origin in handleAddUsage");

        if (
            typeof bytes !== "number" ||
            !Number.isFinite(bytes) ||
            bytes <= 0 ||
            bytes > MAX_USAGE_REPORT_BYTES
        ) {
            throw new Error("Invalid usage bytes");
        }

        if (!toOrigin(originUrl)) throw new Error("Invalid origin in handleAddUsage");

        await recordTabUsage(originUrl, bytes, frameUrl);
        return null;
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
        recordSenderUsage,
        flush,
        startAutoFlush,
    };
}
