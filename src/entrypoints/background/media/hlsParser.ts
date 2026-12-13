import type { LiveMediaFormat, VodMediaFormat } from "@app-types/platforms.types";
import { Parser, type Manifest, type PlaylistItem } from "m3u8-parser";

const MIN_LIVE_SEGMENTS = 4;
const MIN_SAMPLED_DURATION_SECONDS = 4;
export const SHORT_VOD_MAX_SEGMENTS = 15;
const LONG_VOD_SAMPLE_COUNT = 8;

export type HlsBandwidthTrust = "trusted-average" | "unverified";

export type HlsVariant = {
    resolution: number;
    bandwidth: number;
    bandwidthTrust: HlsBandwidthTrust;
    url: string;
};

type HlsSegmentRef = {
    duration: number;
    url: string;
};

export type HlsMediaSummary = {
    isVod: boolean;
    durationSeconds: number;
    hasAdInterruption: boolean;
    liveSegments: HlsSegmentRef[];
    segments: HlsSegmentRef[];
    byteRangeTotalBytes?: number;
};

export type HlsVodSizingPlan =
    | { kind: "exact-byterange"; sizeBytes: number }
    | { kind: "probe-all"; segments: readonly HlsSegmentRef[] }
    | { kind: "manifest-bandwidth" }
    | { kind: "sample-segments"; segments: readonly HlsSegmentRef[] };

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

function classifyBandwidthTrust(item: PlaylistItem): HlsBandwidthTrust {
    const averageBandwidth = parsePositiveAttributeNumber(item.attributes["AVERAGE-BANDWIDTH"]);
    if (averageBandwidth === undefined) return "unverified";
    const peakBandwidth = parsePositiveAttributeNumber(item.attributes.BANDWIDTH);
    return peakBandwidth === undefined || averageBandwidth < peakBandwidth
        ? "trusted-average"
        : "unverified";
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
        const bandwidthTrust = classifyBandwidthTrust(item);
        const existing = byResolution.get(resolution);
        if (!existing || bandwidth > existing.bandwidth) {
            byResolution.set(resolution, { resolution, bandwidth, bandwidthTrust, url });
        }
    }

    const variants = [...byResolution.values()];
    if (!options.requireResolution && variants.some((variant) => variant.resolution > 0)) {
        return variants.filter((variant) => variant.resolution > 0);
    }

    return variants;
}

export function parseMasterVariants(
    m3u8Text: string,
    baseUrl: string,
    options: { requireResolution: boolean },
): { hasPlaylists: boolean; variants: HlsVariant[] } {
    const manifest = parseM3u8(m3u8Text);
    if (!manifest.playlists || manifest.playlists.length === 0) {
        return { hasPlaylists: false, variants: [] };
    }
    return {
        hasPlaylists: true,
        variants: extractMasterVariants(manifest.playlists, baseUrl, options),
    };
}

export function toLiveFormats(variants: readonly HlsVariant[]): LiveMediaFormat[] {
    return variants
        .map((variant): LiveMediaFormat => ({
            kind: "live",
            resolution: variant.resolution,
            sizePerSecondBytes: variant.bandwidth / 8,
        }))
        .toSorted((a, b) => b.resolution - a.resolution);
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

export function summarizeMediaPlaylist(
    m3u8Text: string,
    mediaPlaylistUrl: string,
    maxLiveSegments: number,
): HlsMediaSummary {
    const manifest = parseM3u8(m3u8Text);
    let durationSeconds = 0;
    const allLiveSegments: HlsSegmentRef[] = [];
    const segments: HlsSegmentRef[] = [];
    let allHaveByteRange = manifest.segments.length > 0;
    let byteRangeTotal = 0;
    const seenMaps = new Set<string>();

    for (const segment of manifest.segments) {
        const resolvedUrl = segment.uri ? resolveRelativeUrl(segment.uri, mediaPlaylistUrl) : "";
        if (Number.isFinite(segment.duration) && segment.duration > 0) {
            durationSeconds += segment.duration;
            if (resolvedUrl) {
                segments.push({ duration: segment.duration, url: resolvedUrl });
            }
        }
        if (segment.title === "live") {
            allLiveSegments.push({
                duration: segment.duration,
                url: resolveRelativeUrl(segment.uri, mediaPlaylistUrl),
            });
        }

        const segmentBytes = segment.byterange?.length;
        if (typeof segmentBytes === "number" && Number.isFinite(segmentBytes) && segmentBytes > 0) {
            byteRangeTotal += segmentBytes;
        } else {
            allHaveByteRange = false;
        }

        const map = segment.map;
        // @types/m3u8-parser types map.byterange as required, though m3u8-parser omits it when BYTERANGE is absent.
        const mapRange = map?.byterange as { length?: number; offset?: number } | undefined;
        if (
            map?.uri &&
            typeof mapRange?.length === "number" &&
            Number.isFinite(mapRange.length) &&
            mapRange.length > 0
        ) {
            const mapUrl = resolveRelativeUrl(map.uri, mediaPlaylistUrl);
            const mapOffset =
                typeof mapRange.offset === "number" && Number.isFinite(mapRange.offset)
                    ? mapRange.offset
                    : 0;
            const mapKey = `${mapUrl}\0${mapOffset}\0${mapRange.length}`;
            if (!seenMaps.has(mapKey)) {
                seenMaps.add(mapKey);
                byteRangeTotal += mapRange.length;
            }
        }
    }

    return {
        isVod: Boolean(manifest.endList) || manifest.playlistType === "VOD",
        durationSeconds,
        hasAdInterruption: allLiveSegments.length < MIN_LIVE_SEGMENTS,
        liveSegments: allLiveSegments.slice(0, maxLiveSegments),
        segments,
        ...(allHaveByteRange ? { byteRangeTotalBytes: byteRangeTotal } : {}),
    };
}

function pickInteriorSegments(
    segments: readonly HlsSegmentRef[],
    sampleCount: number,
): HlsSegmentRef[] {
    if (segments.length <= 2) return [...segments];
    const firstInterior = 1;
    const lastInterior = segments.length - 2;
    const interiorCount = lastInterior - firstInterior + 1;
    if (interiorCount <= sampleCount) {
        return segments.slice(firstInterior, lastInterior + 1);
    }
    if (sampleCount <= 1) {
        return [segments[Math.floor(segments.length / 2)]!];
    }

    const picked: HlsSegmentRef[] = [];
    const span = lastInterior - firstInterior;
    for (let i = 0; i < sampleCount; i++) {
        const index = firstInterior + Math.round((i * span) / (sampleCount - 1));
        picked.push(segments[index]!);
    }
    return picked;
}

export function planVodSizing(variant: HlsVariant, summary: HlsMediaSummary): HlsVodSizingPlan {
    if (summary.byteRangeTotalBytes !== undefined && summary.byteRangeTotalBytes > 0) {
        return { kind: "exact-byterange", sizeBytes: summary.byteRangeTotalBytes };
    }
    if (summary.segments.length > 0 && summary.segments.length <= SHORT_VOD_MAX_SEGMENTS) {
        return { kind: "probe-all", segments: summary.segments };
    }
    if (variant.bandwidthTrust === "trusted-average") {
        return { kind: "manifest-bandwidth" };
    }
    if (summary.segments.length > SHORT_VOD_MAX_SEGMENTS) {
        return {
            kind: "sample-segments",
            segments: pickInteriorSegments(summary.segments, LONG_VOD_SAMPLE_COUNT),
        };
    }
    return { kind: "manifest-bandwidth" };
}

export function computeSampledBytesPerSecond(
    samples: ReadonlyArray<{ duration: number; size?: number }>,
): number {
    let totalBytes = 0;
    let totalDuration = 0;

    for (const { duration, size } of samples) {
        if (size === undefined || !(duration > 0)) continue;
        totalBytes += size;
        totalDuration += duration;
    }

    return totalDuration >= MIN_SAMPLED_DURATION_SECONDS ? totalBytes / totalDuration : 0;
}
