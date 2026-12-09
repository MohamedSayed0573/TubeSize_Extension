import type { LiveMediaFormat, MediaEstimate } from "@app-types/platforms.types";
import { MediaEstimateError, type MediaEstimateErrorCode } from "@shared/domain/mediaEstimateError";
import CONFIG from "@shared/utils/constants";

import {
    computeSampledBytesPerSecond,
    type HlsMediaSummary,
    type HlsVariant,
    parseMasterVariants,
    summarizeMediaPlaylist,
    toLiveFormats,
    toVodFormats,
} from "@/entrypoints/background/media/hlsParser";
import { fetchBoundedText, probeContentLength } from "@/entrypoints/background/media/mediaFetch";

export { toVodFormats } from "@/entrypoints/background/media/hlsParser";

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

type FetchManifestOptions = {
    init?: RequestInit;
    timeoutMs?: number;
    maxBytes?: number;
    notFoundCode?: MediaEstimateErrorCode;
    fetchErrorPrefix: string;
    readErrorPrefix: string;
};

async function fetchMediaSummary(
    url: string | URL,
    options: FetchManifestOptions,
): Promise<HlsMediaSummary> {
    const { text, url: finalUrl } = await fetchBoundedText(url, options);
    return summarizeMediaPlaylist(text, finalUrl, CONFIG.NUMBER_OF_SEGMENTS_TO_CHECK);
}

async function fetchMasterVariants(
    masterUrl: string | URL,
    options: FetchManifestOptions & {
        emptyPlaylistsMessage: string;
        requireResolution: boolean;
    },
): Promise<HlsVariant[]> {
    const { text, url: fetchedMasterUrl } = await fetchBoundedText(masterUrl, options);
    const { hasPlaylists, variants } = parseMasterVariants(text, fetchedMasterUrl, {
        requireResolution: options.requireResolution,
    });
    if (!hasPlaylists) {
        throw new MediaEstimateError("no_formats", options.emptyPlaylistsMessage);
    }

    return variants;
}

async function sampleVariantBytesPerSecond(summary: HlsMediaSummary): Promise<number> {
    const probed = await Promise.allSettled(
        summary.liveSegments.map(async (segment) => ({
            duration: segment.duration,
            size: await probeContentLength(segment.url),
        })),
    );

    const samples: Array<{ duration: number; size?: number }> = [];
    for (const result of probed) {
        if (result.status === "fulfilled") samples.push(result.value);
    }

    return computeSampledBytesPerSecond(samples);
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

    let firstMedia: HlsMediaSummary;
    try {
        firstMedia = await fetchMediaSummary(firstVariant.url, mediaFetchOptions);
    } catch {
        return toLiveFormats(variants);
    }
    if (firstMedia.hasAdInterruption) {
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
                        : await fetchMediaSummary(variant.url, mediaFetchOptions);
                const sampledRate = await sampleVariantBytesPerSecond(media);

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
            const mediaSummary = await fetchMediaSummary(firstVariantUrl, {
                init: { cache: "no-store", credentials: "include" },
                timeoutMs: options.timeoutMs,
                maxBytes: options.maxManifestBytes,
                fetchErrorPrefix: "Error fetching media playlist M3U8",
                readErrorPrefix: "Error reading media playlist M3U8",
            });
            if (!mediaSummary.isVod) {
                return {
                    platform: "generic",
                    contentType: "live",
                    ...titleMeta,
                    formats: liveFormats,
                };
            }
            const duration = explicitDuration ?? mediaSummary.durationSeconds;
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
