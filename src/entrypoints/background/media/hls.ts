import type { LiveMediaFormat, MediaEstimate, VodMediaFormat } from "@app-types/platforms.types";
import type { MediaEstimateError, MediaEstimateErrorCode } from "@shared/domain/mediaEstimateError";
import CONFIG from "@shared/utils/constants";
import { Effect, Semaphore } from "effect";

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
import { attempt, failWith } from "@/entrypoints/background/media/mediaEffect";
import {
    fetchBoundedText,
    type FetchBoundedTextOptions,
    probeContentLength,
} from "@/entrypoints/background/media/mediaFetch";

export { toVodFormats } from "@/entrypoints/background/media/hlsParser";

const VOD_PROBE_CONCURRENCY = 6;

interface ResolveHlsOptions {
    sampleSegments?: boolean;
    notFoundCode?: MediaEstimateErrorCode;
}

export type GenericHlsOptions = {
    durationSeconds?: number;
    title?: string;
};

function fetchMediaSummary(
    url: string | URL,
    options: FetchBoundedTextOptions,
): Effect.Effect<HlsMediaSummary, MediaEstimateError> {
    return fetchBoundedText(url, options).pipe(
        Effect.flatMap(({ text, url: finalUrl }) =>
            attempt(() =>
                summarizeMediaPlaylist(text, finalUrl, CONFIG.NUMBER_OF_SEGMENTS_TO_CHECK),
            ),
        ),
    );
}

const fetchMasterVariants = Effect.fnUntraced(function* (
    masterUrl: string | URL,
    options: FetchBoundedTextOptions & {
        emptyPlaylistsMessage: string;
        requireResolution: boolean;
    },
): Effect.fn.Return<HlsVariant[], MediaEstimateError> {
    const { text, url: fetchedMasterUrl } = yield* fetchBoundedText(masterUrl, options);
    const { hasPlaylists, variants } = yield* attempt(() =>
        parseMasterVariants(text, fetchedMasterUrl, {
            requireResolution: options.requireResolution,
        }),
    );
    if (!hasPlaylists) {
        return yield* failWith("no_formats", options.emptyPlaylistsMessage);
    }

    return variants;
});

function sampleVariantBytesPerSecond(summary: HlsMediaSummary): Effect.Effect<number> {
    return Effect.forEach(
        summary.liveSegments,
        ({ duration, url }) =>
            probeContentLength(url).pipe(Effect.map((size) => ({ duration, size }))),
        { concurrency: "unbounded" },
    ).pipe(Effect.map(computeSampledBytesPerSecond));
}

const sampleHlsStreams = Effect.fnUntraced(function* (
    variants: readonly HlsVariant[],
): Effect.fn.Return<LiveMediaFormat[]> {
    const firstVariant = variants.find((variant) => variant.url !== "");
    if (!firstVariant) return toLiveFormats(variants);

    const mediaFetchOptions: FetchBoundedTextOptions = {
        init: { cache: "no-store" },
        fetchErrorPrefix: "Error fetching media playlist M3U8",
        readErrorPrefix: "Error reading media playlist M3U8",
    };

    const firstMedia = yield* fetchMediaSummary(firstVariant.url, mediaFetchOptions).pipe(
        Effect.orElseSucceed(() => undefined),
    );
    if (!firstMedia || firstMedia.hasAdInterruption) return toLiveFormats(variants);

    const sampleVariant = (variant: HlsVariant): Effect.Effect<number> => {
        if (!variant.url) return Effect.succeed(0);
        const media =
            variant === firstVariant
                ? Effect.succeed(firstMedia)
                : fetchMediaSummary(variant.url, mediaFetchOptions);
        return media.pipe(
            Effect.flatMap(sampleVariantBytesPerSecond),
            Effect.orElseSucceed(() => 0),
        );
    };

    const streams = yield* Effect.forEach(
        variants,
        (variant) =>
            sampleVariant(variant).pipe(
                Effect.map((sampledRate): LiveMediaFormat => ({
                    kind: "live",
                    resolution: variant.resolution,
                    sizePerSecondBytes: sampledRate > 0 ? sampledRate : variant.bandwidth / 8,
                })),
            ),
        { concurrency: "unbounded" },
    );

    return streams.toSorted((a, b) => b.resolution - a.resolution);
});

export const resolveHlsStreams = Effect.fnUntraced(function* (
    masterUrl: string | URL,
    options: ResolveHlsOptions = {},
): Effect.fn.Return<LiveMediaFormat[], MediaEstimateError> {
    const variants = yield* fetchMasterVariants(masterUrl, {
        notFoundCode: options.notFoundCode,
        fetchErrorPrefix: "Error fetching master M3U8",
        readErrorPrefix: "Error reading master M3U8",
        emptyPlaylistsMessage: "No playlists found in master M3U8",
        requireResolution: true,
    });

    return options.sampleSegments ? yield* sampleHlsStreams(variants) : toLiveFormats(variants);
});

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

function probeVodSegments(
    segments: ReadonlyArray<{ duration: number; url: string }>,
    limit: Semaphore.Semaphore,
): Effect.Effect<Array<{ duration: number; size: number | undefined }>> {
    return Effect.forEach(
        segments,
        ({ duration, url }) =>
            probeContentLength(url, { credentials: "include" }).pipe(
                limit.withPermits(1),
                Effect.map((size) => ({ duration, size })),
            ),
        { concurrency: "unbounded" },
    );
}

const estimateVodVariantFormat = Effect.fnUntraced(function* (
    variant: HlsVariant,
    summary: HlsMediaSummary,
    durationSeconds: number,
    limit: Semaphore.Semaphore,
): Effect.fn.Return<VodMediaFormat> {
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
            const samples = yield* probeVodSegments(plan.segments, limit);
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
            const samples = yield* probeVodSegments(plan.segments, limit);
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
});

const estimateGenericVodFormats = Effect.fnUntraced(function* (
    sortedVariants: readonly HlsVariant[],
    firstVariant: HlsVariant,
    firstMedia: HlsMediaSummary,
    durationSeconds: number,
    mediaFetchOptions: FetchBoundedTextOptions,
): Effect.fn.Return<VodMediaFormat[]> {
    const limit = yield* Semaphore.make(VOD_PROBE_CONCURRENCY);
    const shouldInspectAllVariants =
        firstMedia.byteRangeTotalBytes !== undefined ||
        firstMedia.segments.length <= SHORT_VOD_MAX_SEGMENTS;

    const formats = yield* Effect.forEach(
        sortedVariants,
        (variant): Effect.Effect<VodMediaFormat> => {
            const estimateFrom = (summary: HlsMediaSummary) =>
                estimateVodVariantFormat(variant, summary, durationSeconds, limit);
            if (variant === firstVariant) return estimateFrom(firstMedia);

            const fallback = () => toManifestVodFormat(variant, durationSeconds);
            if (
                !variant.url ||
                (!shouldInspectAllVariants && variant.bandwidthTrust !== "unverified")
            ) {
                return Effect.succeed(fallback());
            }
            return fetchMediaSummary(variant.url, mediaFetchOptions).pipe(
                Effect.flatMap(estimateFrom),
                Effect.orElseSucceed(fallback),
            );
        },
        { concurrency: "unbounded" },
    );

    return formats.toSorted((a, b) => b.resolution - a.resolution);
});

export const estimateGenericHls = Effect.fnUntraced(function* (
    url: string,
    options: GenericHlsOptions = {},
): Effect.fn.Return<MediaEstimate, MediaEstimateError> {
    const variants = yield* fetchMasterVariants(url, {
        init: { cache: "no-store", credentials: "include" },
        fetchErrorPrefix: "Error fetching HLS playlist",
        readErrorPrefix: "Error reading HLS playlist",
        emptyPlaylistsMessage: "No playlists found in HLS manifest",
        requireResolution: false,
    });

    if (variants.length === 0) {
        return yield* failWith("no_formats", "No usable variants found in HLS playlist");
    }

    const sortedVariants = variants.toSorted((a, b) => b.resolution - a.resolution);
    const titleMeta = options.title ? { title: options.title } : {};
    const explicitDuration = toPositiveDuration(options.durationSeconds);
    const liveFormats = toLiveFormats(sortedVariants);

    const firstVariant = sortedVariants.find((variant) => variant.url !== "");
    if (firstVariant) {
        const mediaFetchOptions: FetchBoundedTextOptions = {
            init: { cache: "no-store", credentials: "include" },
            fetchErrorPrefix: "Error fetching media playlist M3U8",
            readErrorPrefix: "Error reading media playlist M3U8",
        };
        const firstMedia = yield* fetchMediaSummary(firstVariant.url, mediaFetchOptions).pipe(
            Effect.orElseSucceed(() => undefined),
        );
        if (firstMedia && !firstMedia.isVod) {
            return {
                platform: "generic",
                contentType: "live",
                ...titleMeta,
                formats: liveFormats,
            };
        }
        const duration = explicitDuration ?? firstMedia?.durationSeconds ?? 0;
        if (firstMedia && duration > 0) {
            return {
                platform: "generic",
                contentType: "vod",
                ...titleMeta,
                durationSeconds: duration,
                formats: yield* estimateGenericVodFormats(
                    sortedVariants,
                    firstVariant,
                    firstMedia,
                    duration,
                    mediaFetchOptions,
                ),
            };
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
});
