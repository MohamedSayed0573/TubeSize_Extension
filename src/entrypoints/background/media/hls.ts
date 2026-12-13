import type { LiveMediaFormat, MediaEstimate, VodMediaFormat } from "@app-types/platforms.types";
import { MediaEstimateError, type MediaEstimateErrorCode } from "@shared/domain/mediaEstimateError";
import CONFIG from "@shared/utils/constants";
import pLimit from "p-limit";

import {
    computeSampledBytesPerSecond,
    type HlsMediaSummary,
    type HlsVariant,
    parseMasterVariants,
    planVodSizing,
    SHORT_VOD_MAX_SEGMENTS,
    summarizeMediaPlaylist,
    toLiveFormats,
    toVodFormats,
} from "@/entrypoints/background/media/hlsParser";
import { fetchBoundedText, probeContentLength } from "@/entrypoints/background/media/mediaFetch";

export { toVodFormats } from "@/entrypoints/background/media/hlsParser";

const VOD_PROBE_CONCURRENCY = 6;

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

function toManifestVodFormat(variant: HlsVariant, durationSeconds: number): VodMediaFormat {
    const sizePerSecondBytes = variant.bandwidth / 8;
    return {
        kind: "vod",
        resolution: variant.resolution,
        sizeBytes: Math.round(sizePerSecondBytes * durationSeconds),
        sizePerSecondBytes,
    };
}

async function probeVodSegments(
    segments: ReadonlyArray<{ duration: number; url: string }>,
    limit: ReturnType<typeof pLimit>,
    timeoutMs?: number,
): Promise<Array<{ duration: number; size: number | undefined }>> {
    return Promise.all(
        segments.map((segment) =>
            limit(async () => ({
                duration: segment.duration,
                size: await probeContentLength(segment.url, {
                    credentials: "include",
                    ...(timeoutMs !== undefined && { timeoutMs }),
                }),
            })),
        ),
    );
}

async function estimateVodVariantFormat(
    variant: HlsVariant,
    summary: HlsMediaSummary,
    durationSeconds: number,
    limit: ReturnType<typeof pLimit>,
    timeoutMs?: number,
): Promise<VodMediaFormat> {
    const plan = planVodSizing(variant, summary);

    switch (plan.kind) {
        case "exact-byterange":
            return {
                kind: "vod",
                resolution: variant.resolution,
                sizeBytes: plan.sizeBytes,
                sizePerSecondBytes: plan.sizeBytes / durationSeconds,
            };

        case "probe-all": {
            const samples = await probeVodSegments(plan.segments, limit, timeoutMs);
            if (samples.length > 0 && samples.every((sample) => sample.size !== undefined)) {
                const totalBytes = samples.reduce((sum, sample) => sum + (sample.size ?? 0), 0);
                return {
                    kind: "vod",
                    resolution: variant.resolution,
                    sizeBytes: totalBytes,
                    sizePerSecondBytes: totalBytes / durationSeconds,
                };
            }
            const rate = computeSampledBytesPerSecond(samples);
            if (rate > 0) {
                return {
                    kind: "vod",
                    resolution: variant.resolution,
                    sizeBytes: Math.round(rate * durationSeconds),
                    sizePerSecondBytes: rate,
                };
            }
            return toManifestVodFormat(variant, durationSeconds);
        }

        case "sample-segments": {
            const samples = await probeVodSegments(plan.segments, limit, timeoutMs);
            const rate = computeSampledBytesPerSecond(samples);
            if (rate > 0) {
                return {
                    kind: "vod",
                    resolution: variant.resolution,
                    sizeBytes: Math.round(rate * durationSeconds),
                    sizePerSecondBytes: rate,
                };
            }
            return toManifestVodFormat(variant, durationSeconds);
        }

        case "manifest-bandwidth":
            return toManifestVodFormat(variant, durationSeconds);
    }
}

async function estimateGenericVodFormats(
    sortedVariants: readonly HlsVariant[],
    firstVariant: HlsVariant,
    firstMedia: HlsMediaSummary,
    durationSeconds: number,
    mediaFetchOptions: FetchManifestOptions,
    timeoutMs?: number,
): Promise<VodMediaFormat[]> {
    const limit = pLimit(VOD_PROBE_CONCURRENCY);
    const shouldInspectAllVariants =
        firstMedia.byteRangeTotalBytes !== undefined ||
        firstMedia.segments.length <= SHORT_VOD_MAX_SEGMENTS;

    const formats = await Promise.all(
        sortedVariants.map(async (variant): Promise<VodMediaFormat> => {
            if (variant === firstVariant) {
                return estimateVodVariantFormat(
                    variant,
                    firstMedia,
                    durationSeconds,
                    limit,
                    timeoutMs,
                );
            }

            if (
                !variant.url ||
                (!shouldInspectAllVariants && variant.bandwidthTrust !== "unverified")
            ) {
                return toManifestVodFormat(variant, durationSeconds);
            }

            let summary: HlsMediaSummary;
            try {
                summary = await fetchMediaSummary(variant.url, mediaFetchOptions);
            } catch {
                return toManifestVodFormat(variant, durationSeconds);
            }

            return estimateVodVariantFormat(variant, summary, durationSeconds, limit, timeoutMs);
        }),
    );

    return formats.toSorted((a, b) => b.resolution - a.resolution);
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

    const firstVariant = sortedVariants.find((variant) => variant.url !== "");
    if (firstVariant) {
        const mediaFetchOptions: FetchManifestOptions = {
            init: { cache: "no-store", credentials: "include" },
            timeoutMs: options.timeoutMs,
            maxBytes: options.maxManifestBytes,
            fetchErrorPrefix: "Error fetching media playlist M3U8",
            readErrorPrefix: "Error reading media playlist M3U8",
        };
        try {
            const firstMedia = await fetchMediaSummary(firstVariant.url, mediaFetchOptions);
            if (!firstMedia.isVod) {
                return {
                    platform: "generic",
                    contentType: "live",
                    ...titleMeta,
                    formats: liveFormats,
                };
            }
            const duration = explicitDuration ?? firstMedia.durationSeconds;
            if (duration > 0) {
                const formats = await estimateGenericVodFormats(
                    sortedVariants,
                    firstVariant,
                    firstMedia,
                    duration,
                    mediaFetchOptions,
                    options.timeoutMs,
                );
                return {
                    platform: "generic",
                    contentType: "vod",
                    ...titleMeta,
                    durationSeconds: duration,
                    formats,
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
