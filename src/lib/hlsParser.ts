import type { LiveMediaFormat, VodMediaFormat } from "@app-types/platforms.types";
import { Parser, type Manifest, type PlaylistItem } from "m3u8-parser";

const MIN_LIVE_SEGMENTS = 4;
const MIN_SAMPLED_DURATION_SECONDS = 4;

export type HlsVariant = {
    resolution: number;
    bandwidth: number;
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

    for (const segment of manifest.segments) {
        if (Number.isFinite(segment.duration) && segment.duration > 0) {
            durationSeconds += segment.duration;
        }
        if (segment.title === "live") {
            allLiveSegments.push({
                duration: segment.duration,
                url: resolveRelativeUrl(segment.uri, mediaPlaylistUrl),
            });
        }
    }

    return {
        isVod: Boolean(manifest.endList) || manifest.playlistType === "VOD",
        durationSeconds,
        hasAdInterruption: allLiveSegments.length < MIN_LIVE_SEGMENTS,
        liveSegments: allLiveSegments.slice(0, maxLiveSegments),
    };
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
