import type { LiveMediaFormat, MediaEstimate, VodMediaFormat } from "@app-types/platforms.types";
import CONFIG from "@lib/constants";
import { MediaEstimateError, type MediaEstimateErrorCode } from "@lib/mediaEstimateError";
import { fetchBoundedText, probeContentLength } from "@lib/mediaFetch";
import { Parser, type Manifest, type PlaylistItem } from "m3u8-parser";

const MIN_LIVE_SEGMENTS = 4;
const MIN_SAMPLED_DURATION_SECONDS = 4;

interface ResolveHlsOptions {
    sampleSegments?: boolean;
    notFoundCode?: MediaEstimateErrorCode;
}

export type GenericHlsOptions = {
    durationSeconds?: number;
    title?: string;
    timeoutMs?: number;
    maxManifestBytes?: number;
};

type HlsVariant = {
    resolution: number;
    bandwidth: number;
    url: string;
};

type FetchManifestOptions = {
    init?: RequestInit;
    timeoutMs?: number;
    maxBytes?: number;
    notFoundCode?: MediaEstimateErrorCode;
    fetchErrorPrefix: string;
    readErrorPrefix: string;
};

function parseM3u8(m3u8Text: string): Manifest {
    const parser = new Parser();
    parser.push(m3u8Text);
    parser.end();
    return parser.manifest;
}

function resolveRelativeUrl(uri: string, baseUrl: string): string {
    try {
        return new URL(uri, baseUrl).href;
    } catch {
        return uri;
    }
}

function parsePositiveAttributeNumber(value: unknown): number | undefined {
    if (typeof value === "number") {
        return Number.isFinite(value) && value > 0 ? value : undefined;
    }
    if (typeof value === "string" && value.trim() !== "") {
        const parsed = Number(value);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
    }
    return undefined;
}

function getVariantBandwidth(item: PlaylistItem): number | undefined {
    return (
        parsePositiveAttributeNumber(item.attributes["AVERAGE-BANDWIDTH"]) ??
        parsePositiveAttributeNumber(item.attributes.BANDWIDTH)
    );
}

async function fetchM3u8Manifest(
    url: string | URL,
    options: FetchManifestOptions,
): Promise<{ manifest: Manifest; url: string }> {
    const { text, url: finalUrl } = await fetchBoundedText(url, options);
    return { manifest: parseM3u8(text), url: finalUrl };
}

function extractMasterVariants(
    playlists: readonly PlaylistItem[],
    baseUrl: string,
    options: { requireResolution: boolean },
): HlsVariant[] {
    const byResolution = new Map<number, HlsVariant>();

    for (const item of playlists) {
        const bandwidth = getVariantBandwidth(item);
        if (!bandwidth) continue;

        const rawHeight = item.attributes.RESOLUTION?.height;
        const resolution =
            typeof rawHeight === "number" && Number.isFinite(rawHeight) && rawHeight > 0
                ? rawHeight
                : 0;
        if (options.requireResolution && resolution === 0) continue;

        const url = item.uri ? resolveRelativeUrl(item.uri, baseUrl) : "";
        const existing = byResolution.get(resolution);
        if (!existing || bandwidth > existing.bandwidth) {
            byResolution.set(resolution, { resolution, bandwidth, url });
        }
    }

    const variants = [...byResolution.values()];
    if (!options.requireResolution && variants.some((variant) => variant.resolution > 0)) {
        return variants.filter((variant) => variant.resolution > 0);
    }

    return variants;
}

async function fetchMasterVariants(
    masterUrl: string | URL,
    options: FetchManifestOptions & {
        emptyPlaylistsMessage: string;
        requireResolution: boolean;
    },
): Promise<HlsVariant[]> {
    const { manifest, url: fetchedMasterUrl } = await fetchM3u8Manifest(masterUrl, options);
    if (!manifest.playlists || manifest.playlists.length === 0) {
        throw new MediaEstimateError("no_formats", options.emptyPlaylistsMessage);
    }

    return extractMasterVariants(manifest.playlists, fetchedMasterUrl, {
        requireResolution: options.requireResolution,
    });
}

function toLiveFormats(variants: readonly HlsVariant[]): LiveMediaFormat[] {
    return variants
        .map((variant): LiveMediaFormat => ({
            kind: "live",
            resolution: variant.resolution,
            sizePerSecondBytes: variant.bandwidth / 8,
        }))
        .toSorted((a, b) => b.resolution - a.resolution);
}

function hasAdInterruption(manifest: Manifest): boolean {
    const liveSegments = manifest.segments.filter((segment) => segment.title === "live");
    return liveSegments.length < MIN_LIVE_SEGMENTS;
}

async function sampleVariantBytesPerSecond(
    manifest: Manifest,
    mediaPlaylistUrl: string,
): Promise<number> {
    const liveSegments = manifest.segments
        .filter((segment) => segment.title === "live")
        .slice(0, CONFIG.NUMBER_OF_SEGMENTS_TO_CHECK)
        .map((segment) => ({
            duration: segment.duration,
            url: resolveRelativeUrl(segment.uri, mediaPlaylistUrl),
        }));

    const probed = await Promise.allSettled(
        liveSegments.map(async (segment) => ({
            duration: segment.duration,
            size: await probeContentLength(segment.url),
        })),
    );

    let totalBytes = 0;
    let totalDuration = 0;

    for (const result of probed) {
        if (result.status !== "fulfilled") continue;
        const { duration, size } = result.value;
        if (size === undefined || !(duration > 0)) continue;
        totalBytes += size;
        totalDuration += duration;
    }

    return totalDuration >= MIN_SAMPLED_DURATION_SECONDS ? totalBytes / totalDuration : 0;
}

async function sampleHlsStreams(variants: readonly HlsVariant[]): Promise<LiveMediaFormat[]> {
    const firstVariant = variants.find((variant) => variant.url !== "");
    if (!firstVariant) {
        return toLiveFormats(variants);
    }

    const mediaFetchOptions: FetchManifestOptions = {
        init: { cache: "no-store" },
        fetchErrorPrefix: "Error fetching media playlist M3U8",
        readErrorPrefix: "Error reading media playlist M3U8",
    };

    let firstMedia: { manifest: Manifest; url: string };
    try {
        firstMedia = await fetchM3u8Manifest(firstVariant.url, mediaFetchOptions);
    } catch {
        return toLiveFormats(variants);
    }
    if (hasAdInterruption(firstMedia.manifest)) {
        return toLiveFormats(variants);
    }

    const streams = await Promise.all(
        variants.map(async (variant): Promise<LiveMediaFormat> => {
            const fallbackRate = variant.bandwidth / 8;
            if (!variant.url) {
                return {
                    kind: "live",
                    resolution: variant.resolution,
                    sizePerSecondBytes: fallbackRate,
                };
            }

            try {
                const media =
                    variant === firstVariant
                        ? firstMedia
                        : await fetchM3u8Manifest(variant.url, mediaFetchOptions);
                const sampledRate = await sampleVariantBytesPerSecond(media.manifest, media.url);

                return {
                    kind: "live",
                    resolution: variant.resolution,
                    sizePerSecondBytes: sampledRate > 0 ? sampledRate : fallbackRate,
                };
            } catch {
                return {
                    kind: "live",
                    resolution: variant.resolution,
                    sizePerSecondBytes: fallbackRate,
                };
            }
        }),
    );

    return streams.toSorted((a, b) => b.resolution - a.resolution);
}

export async function resolveHlsStreams(
    masterUrl: string | URL,
    options: ResolveHlsOptions = {},
): Promise<LiveMediaFormat[]> {
    const variants = await fetchMasterVariants(masterUrl, {
        notFoundCode: options.notFoundCode,
        fetchErrorPrefix: "Error fetching master M3U8",
        readErrorPrefix: "Error reading master M3U8",
        emptyPlaylistsMessage: "No playlists found in master M3U8",
        requireResolution: true,
    });

    return options.sampleSegments ? sampleHlsStreams(variants) : toLiveFormats(variants);
}

export function toVodFormats(
    streams: readonly LiveMediaFormat[],
    durationSeconds: number,
): VodMediaFormat[] {
    return streams.map((stream) => ({
        kind: "vod",
        resolution: stream.resolution,
        sizeBytes: Math.round(stream.sizePerSecondBytes * durationSeconds),
        sizePerSecondBytes: stream.sizePerSecondBytes,
    }));
}

function sumSegmentDurations(manifest: Manifest): number {
    let total = 0;
    for (const segment of manifest.segments) {
        if (Number.isFinite(segment.duration) && segment.duration > 0) {
            total += segment.duration;
        }
    }
    return total;
}

function isVodPlaylist(manifest: Manifest): boolean {
    return Boolean(manifest.endList) || manifest.playlistType === "VOD";
}

function toPositiveDuration(value: number | undefined): number | undefined {
    return value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined;
}

export async function estimateGenericHls(
    url: string,
    options: GenericHlsOptions = {},
): Promise<MediaEstimate> {
    const variants = await fetchMasterVariants(url, {
        init: { cache: "no-store", credentials: "include" },
        timeoutMs: options.timeoutMs,
        maxBytes: options.maxManifestBytes,
        fetchErrorPrefix: "Error fetching HLS playlist",
        readErrorPrefix: "Error reading HLS playlist",
        emptyPlaylistsMessage: "No playlists found in HLS manifest",
        requireResolution: false,
    });

    if (variants.length === 0) {
        throw new MediaEstimateError("no_formats", "No usable variants found in HLS playlist");
    }

    const sortedVariants = variants.toSorted((a, b) => b.resolution - a.resolution);
    const titleMeta = options.title ? { title: options.title } : {};
    const explicitDuration = toPositiveDuration(options.durationSeconds);
    const liveFormats = toLiveFormats(sortedVariants);

    const firstVariantUrl = sortedVariants.find((variant) => variant.url !== "")?.url;
    if (firstVariantUrl) {
        try {
            const { manifest: mediaManifest } = await fetchM3u8Manifest(firstVariantUrl, {
                init: { cache: "no-store", credentials: "include" },
                timeoutMs: options.timeoutMs,
                maxBytes: options.maxManifestBytes,
                fetchErrorPrefix: "Error fetching media playlist M3U8",
                readErrorPrefix: "Error reading media playlist M3U8",
            });
            if (!isVodPlaylist(mediaManifest)) {
                return {
                    platform: "generic",
                    contentType: "live",
                    ...titleMeta,
                    formats: liveFormats,
                };
            }
            const duration = explicitDuration ?? sumSegmentDurations(mediaManifest);
            if (duration > 0) {
                return {
                    platform: "generic",
                    contentType: "vod",
                    ...titleMeta,
                    durationSeconds: duration,
                    formats: toVodFormats(liveFormats, duration),
                };
            }
        } catch {
            // Fall back to explicit duration or live estimate using master playlist bandwidths.
        }
    }

    if (explicitDuration !== undefined) {
        return {
            platform: "generic",
            contentType: "vod",
            ...titleMeta,
            durationSeconds: explicitDuration,
            formats: toVodFormats(liveFormats, explicitDuration),
        };
    }

    return {
        platform: "generic",
        contentType: "live",
        ...titleMeta,
        formats: liveFormats,
    };
}
