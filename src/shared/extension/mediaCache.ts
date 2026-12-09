import type { MediaEstimate } from "@app-types/platforms.types";
import type { PlatformId } from "@app-types/types";
import { getSettings } from "@shared/extension/settings";
import CONFIG from "@shared/utils/constants";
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

function mediaCachePrefix(target: PlatformId) {
    return `local:${target}:` as const;
}

function mediaCacheItem(target: PlatformId, id: string) {
    return storage.defineItem<CachedMediaEntry>(`${mediaCachePrefix(target)}${id}`);
}

const playlistManifestItem = (playlistId: string) =>
    storage.defineItem<{ data: CachedPlaylistManifest; expiry: number }>(
        `${mediaCachePrefix("youtube")}playlist:${playlistId}`,
    );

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

const isValidManifest = (id: string, d?: CachedPlaylistManifest) =>
    Boolean(d && d.playlistId === id && Array.isArray(d.items) && d.items.length > 0);

export async function getPlaylistManifestCache(id: string): Promise<CachedPlaylistManifest | null> {
    const item = playlistManifestItem(id);
    const cached = await item.getValue();
    if (!cached) return null;
    if (!isFresh(cached) || !isValidManifest(id, cached.data)) {
        await item.removeValue();
        return null;
    }
    return cached.data;
}

export async function savePlaylistManifestCache(
    id: string,
    data: CachedPlaylistManifest,
    ttlSeconds: number = CONFIG.PLAYLIST_CACHE_TTL,
): Promise<void> {
    if (!isValidManifest(id, data) || !isPositiveFinite(ttlSeconds)) return;
    await playlistManifestItem(id).setValue({ data, expiry: Date.now() + ttlSeconds * 1000 });
}

export async function clearMediaCache(): Promise<void> {
    const snapshot = await storage.snapshot("local");
    const prefixes = CONFIG.PLATFORMS.map((platform) => mediaCachePrefix(platform));
    const keys = Object.keys(snapshot)
        .filter((key) => prefixes.some((prefix) => `local:${key}`.startsWith(prefix)))
        .map((key) => `local:${key}` as StorageItemKey);

    if (keys.length > 0) await storage.removeItems(keys);
}
