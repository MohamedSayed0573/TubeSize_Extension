import type { MediaEstimate } from "@app-types/platforms.types";
import type { PlatformId } from "@app-types/types";
import CONFIG from "@lib/constants";
import { getSettings } from "@lib/settings";
import { storage, type StorageItemKey } from "@wxt-dev/storage";

type CachedMediaEntry = {
    data: MediaEstimate;
    expiry: number;
};

export type CachedPlaylistManifestItem = {
    videoId: string;
    isPlayable?: boolean;
    isLive?: boolean;
};

export type CachedPlaylistManifest = {
    playlistId: string;
    title?: string;
    truncated: boolean;
    items: CachedPlaylistManifestItem[];
};

type CachedPlaylistManifestEntry = {
    data: CachedPlaylistManifest;
    expiry: number;
};

function mediaCachePrefix(target: PlatformId) {
    return `local:${target}:` as const;
}

function mediaCacheItem(target: PlatformId, id: string) {
    return storage.defineItem<CachedMediaEntry>(`${mediaCachePrefix(target)}${id}`);
}

function playlistManifestCacheItem(playlistId: string) {
    return storage.defineItem<CachedPlaylistManifestEntry>(
        `${mediaCachePrefix("youtube")}playlist:${playlistId}`,
    );
}

function isFresh(entry: { expiry?: unknown } | null): boolean {
    return entry !== null && typeof entry.expiry === "number" && entry.expiry > Date.now();
}

function isPositiveFinite(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function hasValidWritePayload(target: PlatformId, data: MediaEstimate): boolean {
    if (data.platform !== target || data.formats.length === 0) return false;
    if (data.contentType === "vod" && !isPositiveFinite(data.durationSeconds)) return false;

    return data.formats.every(
        (format) =>
            isPositiveFinite(format.sizePerSecondBytes) &&
            (format.kind !== "vod" || isPositiveFinite(format.sizeBytes)),
    );
}

export async function getMediaCache(target: PlatformId, id: string): Promise<MediaEstimate | null> {
    const item = mediaCacheItem(target, id);
    const cached = await item.getValue();

    if (!cached) return null;

    if (
        !isFresh(cached) ||
        cached.data?.platform !== target ||
        !Array.isArray(cached.data.formats) ||
        cached.data.formats.length === 0
    ) {
        await item.removeValue();
        return null;
    }

    return cached.data;
}

export async function saveMediaCache(
    target: PlatformId,
    id: string,
    data: MediaEstimate,
    ttlSeconds?: number,
): Promise<void> {
    if (!hasValidWritePayload(target, data)) return;

    const ttl = ttlSeconds ?? (await getSettings()).cacheTTL;
    if (!isPositiveFinite(ttl)) return;

    await mediaCacheItem(target, id).setValue({
        data,
        expiry: Date.now() + ttl * 1000,
    });
}

function hasValidPlaylistManifest(
    playlistId: string,
    data: CachedPlaylistManifest | undefined,
): boolean {
    return Boolean(
        data &&
        data.playlistId === playlistId &&
        Array.isArray(data.items) &&
        data.items.length > 0,
    );
}

export async function getPlaylistManifestCache(
    playlistId: string,
): Promise<CachedPlaylistManifest | null> {
    const item = playlistManifestCacheItem(playlistId);
    const cached = await item.getValue();

    if (!cached) return null;

    if (!isFresh(cached) || !hasValidPlaylistManifest(playlistId, cached.data)) {
        await item.removeValue();
        return null;
    }

    return cached.data;
}

export async function savePlaylistManifestCache(
    playlistId: string,
    data: CachedPlaylistManifest,
    ttlSeconds: number = CONFIG.PLAYLIST_CACHE_TTL,
): Promise<void> {
    if (!hasValidPlaylistManifest(playlistId, data) || !isPositiveFinite(ttlSeconds)) return;

    await playlistManifestCacheItem(playlistId).setValue({
        data,
        expiry: Date.now() + ttlSeconds * 1000,
    });
}

export async function clearMediaCache(): Promise<void> {
    const snapshot = await storage.snapshot("local");
    const prefixes = CONFIG.PLATFORMS.map((platform) => mediaCachePrefix(platform));
    const keys = Object.keys(snapshot)
        .filter((key) => prefixes.some((prefix) => `local:${key}`.startsWith(prefix)))
        .map((key) => `local:${key}` as StorageItemKey);

    if (keys.length > 0) await storage.removeItems(keys);
}
