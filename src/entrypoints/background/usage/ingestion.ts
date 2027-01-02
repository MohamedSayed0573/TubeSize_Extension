import type { Origin, Traffic, UsageDeletion, VideoKey } from "@app-types/types";
import { getSiteKey, toOrigin } from "@shared/domain/domain";
import {
    type ParsedPlatformMedia,
    parsePlatformMediaUrl,
    toVideoKey,
} from "@shared/domain/platformUrl";
import { getTrackingEnabled } from "@shared/domain/trackingPolicy";
import { typedEntries } from "@shared/utils/utils";

import { refreshUsageBadge } from "@/badge";
import {
    MAX_SAFE_BYTES,
    type SiteUsage,
    addSafeBytes,
    clearDatabaseData,
    commitUsageBatch,
    deleteSiteUsageOrigins,
    deleteUsageDates,
    deleteWatchHistoryEntry,
    setAllSiteUsage,
} from "@/db";

import { recordVideoMetadata } from "./videoMetadata";

export const USAGE_FLUSH_INTERVAL_MS = 3000;
const MAX_USAGE_REPORT_BYTES = 1_000_000_000_000;

interface UsageSnapshot {
    origins: Record<Origin, number>;
    /** The part of `origins` that was sent. */
    uploads: Record<Origin, number>;
    videos: Record<VideoKey, number>;
}

export interface UsageIngestionDeps {
    recordMetadata?: (media: ParsedPlatformMedia, url: string) => Promise<void>;
    isTrackingEnabled?: () => Promise<boolean> | boolean;
    commitBatch?: typeof commitUsageBatch;
}

export interface UsageIngestion {
    readonly hasPendingUsage: boolean;
    bufferTabUsage(tabUrl: string, traffic: Traffic, frameUrl?: string): boolean;
    recordSenderUsage(sender: chrome.runtime.MessageSender, traffic: Traffic): Promise<null>;
    flush(): Promise<void>;
    clearUsage(): Promise<void>;
    deleteUsage(deletion: UsageDeletion): Promise<void>;
    replaceSiteUsage(siteUsage: SiteUsage[]): Promise<void>;
    startAutoFlush(): () => void;
}

export function isExtensionUrl(url: string | undefined): boolean {
    return !!url && (url.startsWith("chrome-extension://") || url.startsWith("moz-extension://"));
}

function isByteCount(value: number): boolean {
    return Number.isFinite(value) && value >= 0;
}

function resolvePlatformMedia(
    tabUrl: string,
    frameUrl?: string,
): { media: ParsedPlatformMedia; url: string } | undefined {
    const tabMatched = parsePlatformMediaUrl(tabUrl);
    if (tabMatched) {
        return { media: tabMatched.parsed, url: tabUrl };
    }

    if (frameUrl) {
        const frameMatched = parsePlatformMediaUrl(frameUrl, { includeEmbeds: true });
        if (frameMatched) {
            return { media: frameMatched.parsed, url: frameMatched.canonicalUrl };
        }
    }

    return undefined;
}

export function createUsageIngestion(deps: UsageIngestionDeps = {}): UsageIngestion {
    const recordMetadata = deps.recordMetadata ?? recordVideoMetadata;
    const isTrackingEnabled = deps.isTrackingEnabled ?? getTrackingEnabled;
    const persistUsageBatch = deps.commitBatch ?? commitUsageBatch;

    let origins: Record<Origin, number> = {};
    let uploads: Record<Origin, number> = {};
    let videos: Record<VideoKey, number> = {};
    let timerId: ReturnType<typeof setInterval> | undefined;
    let lastWrite: Promise<unknown> = Promise.resolve();

    function drain(): UsageSnapshot {
        const snapshot = { origins, uploads, videos };
        origins = {};
        uploads = {};
        videos = {};
        return snapshot;
    }

    function restore(snapshot: UsageSnapshot) {
        for (const [origin, bytes] of typedEntries(snapshot.origins)) {
            origins[origin] = addSafeBytes(origins[origin] ?? 0, bytes);
        }

        for (const [origin, bytes] of typedEntries(snapshot.uploads)) {
            uploads[origin] = addSafeBytes(uploads[origin] ?? 0, bytes);
        }

        for (const [videoKey, bytes] of typedEntries(snapshot.videos)) {
            videos[videoKey] = addSafeBytes(videos[videoKey] ?? 0, bytes);
        }
    }

    function hasPendingUsage(): boolean {
        return Object.keys(origins).length > 0 || Object.keys(videos).length > 0;
    }

    function writeDrained<T>(write: (snapshot: UsageSnapshot) => Promise<T>): Promise<T> {
        const previous = lastWrite;
        const current = (async () => {
            await previous;
            const snapshot = drain();
            try {
                return await write(snapshot);
            } catch (err) {
                restore(snapshot);
                throw err;
            }
        })();
        lastWrite = current.catch(() => {});
        return current;
    }

    function savePendingUsage(): Promise<boolean> {
        return writeDrained(persistUsageBatch);
    }

    async function flush(): Promise<void> {
        if (!hasPendingUsage()) return;

        const committedSiteUsage = await savePendingUsage();
        if (committedSiteUsage) {
            await refreshUsageBadge();
        }
    }

    function clearUsage(): Promise<void> {
        return writeDrained(clearDatabaseData);
    }

    async function deleteUsage(deletion: UsageDeletion): Promise<void> {
        await savePendingUsage();
        switch (deletion.type) {
            case "site": {
                return await deleteSiteUsageOrigins(
                    (origin) => getSiteKey(origin) === deletion.siteKey,
                );
            }
            case "dates": {
                return await deleteUsageDates(deletion.from, deletion.to);
            }
            case "video": {
                return await deleteWatchHistoryEntry(deletion.day, deletion.videoKey);
            }
        }
    }

    function replaceSiteUsage(siteUsage: SiteUsage[]): Promise<void> {
        return writeDrained(async ({ videos: unsavedVideos }) => {
            await setAllSiteUsage(siteUsage);
            restore({ origins: {}, uploads: {}, videos: unsavedVideos });
        });
    }

    function bufferTabUsage(
        tabUrl: string,
        { downloaded, uploaded }: Traffic,
        frameUrl?: string,
    ): boolean {
        const bytes = downloaded + uploaded;
        if (!Number.isFinite(bytes) || bytes <= 0 || bytes > MAX_SAFE_BYTES) return false;
        if (isExtensionUrl(tabUrl) || isExtensionUrl(frameUrl)) return false;

        const origin = toOrigin(tabUrl);
        if (!origin) return false;

        origins[origin] = addSafeBytes(origins[origin] ?? 0, bytes);
        if (uploaded > 0) uploads[origin] = addSafeBytes(uploads[origin] ?? 0, uploaded);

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

    async function recordSenderUsage(
        sender: chrome.runtime.MessageSender,
        traffic: Traffic,
    ): Promise<null> {
        const tabUrl = sender.tab?.url;
        const frameUrl = sender.url;
        if (isExtensionUrl(tabUrl) || isExtensionUrl(frameUrl)) return null;

        const originUrl = tabUrl || frameUrl;
        if (!originUrl) throw new Error("No origin in handleAddUsage");

        const { downloaded, uploaded } = traffic;
        const bytes = downloaded + uploaded;
        if (
            !isByteCount(downloaded) ||
            !isByteCount(uploaded) ||
            bytes === 0 ||
            bytes > MAX_USAGE_REPORT_BYTES
        ) {
            throw new Error("Invalid usage bytes");
        }

        if (!toOrigin(originUrl)) throw new Error("Invalid origin in handleAddUsage");

        if (!(await isTrackingEnabled())) return null;
        if (!bufferTabUsage(originUrl, traffic, frameUrl)) return null;
        await flush();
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
            return hasPendingUsage();
        },
        bufferTabUsage,
        recordSenderUsage,
        flush,
        clearUsage,
        deleteUsage,
        replaceSiteUsage,
        startAutoFlush,
    };
}
