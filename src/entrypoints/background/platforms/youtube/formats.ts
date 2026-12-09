import type {
    AudioCodec,
    AudioItag,
    AudioStreamInfo,
    LiveMediaFormat,
    VideoCodec,
    VideoItag,
    VodMediaFormat,
} from "@app-types/platforms.types";

import { parseAudioCodec, parseVideoCodec } from "@/entrypoints/background/media";

import type { ytInitialPlayerResponse } from "./innertube";

const AUDIO_ITAG = 251;
const LIVE_AUDIO_ITAG = 140;

type AdaptiveFormat = ytInitialPlayerResponse["streamingData"]["adaptiveFormats"][number];

type ChosenVideoFormat = {
    formatId: number;
    height: number;
    sizeBytes: number;
    codec?: VideoCodec;
    fps?: number;
    itags: VideoItag[];
};

const VIDEO_ITAGS: Record<VideoCodec, Partial<Record<number, number[]>>> = {
    av01: {
        144: [394],
        240: [395],
        360: [396],
        480: [397],
        720: [398],
        1080: [399],
        1440: [400],
        2160: [401],
        4320: [402],
    },
    vp9: {
        144: [278],
        240: [242],
        360: [243],
        480: [244],
        720: [247, 302, 334],
        1080: [248, 303, 335],
        1440: [271, 308, 336],
        2160: [313, 315, 337],
        4320: [272, 571],
    },
    avc: {
        144: [160],
        240: [133],
        360: [134],
        480: [135],
        720: [136, 298],
        1080: [137, 299],
        1440: [264],
        2160: [266],
        4320: [138],
    },
};

function getFormatSizeBytes(format: AdaptiveFormat, isLive: boolean): number {
    if (isLive) {
        return format.bitrate ? (format.bitrate * 3600) / 8 : 0;
    }
    return Number(format.contentLength || "0");
}

// qualityLabel is the label YouTube itself shows (e.g. "720p60 HDR"). It stays
// nominal on non-16:9 videos, where the actual height is 546 instead of 720.
function getFormatHeight(format: AdaptiveFormat): number {
    const labelHeight = Number.parseInt(format.qualityLabel ?? "", 10);
    return Number.isNaN(labelHeight) ? (format.height ?? 0) : labelHeight;
}

function average(values: number[]): number | undefined {
    if (values.length === 0) return undefined;
    return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

type AudioItagEntry = {
    codec?: AudioCodec;
    bitrates: number[];
    sizes: number[];
};

// YouTube can return the same itag several times with different bitrates/sizes.
function parseAudioFormats(data: ytInitialPlayerResponse): AudioItag[] {
    const isLive = data.videoDetails.isLive || false;
    const entriesById = new Map<number, AudioItagEntry>();

    for (const format of data.streamingData.adaptiveFormats) {
        // mimeType is optional in the schema; fall back to the known audio itags
        // so a preferred format is not dropped when YouTube omits it.
        const isKnownAudioItag = format.itag === AUDIO_ITAG || format.itag === LIVE_AUDIO_ITAG;
        const isAudio = format.mimeType?.startsWith("audio/") ?? isKnownAudioItag;
        if (!isAudio) continue;

        const entry = entriesById.get(format.itag) ?? {
            codec: parseAudioCodec(format.mimeType),
            bitrates: [],
            sizes: [],
        };

        if (format.bitrate !== undefined) entry.bitrates.push(format.bitrate);
        entry.sizes.push(getFormatSizeBytes(format, isLive));
        entriesById.set(format.itag, entry);
    }

    return [...entriesById].map(([formatId, entry]) => ({
        formatId,
        codec: entry.codec,
        bitrate: average(entry.bitrates),
        sizeBytes: average(entry.sizes) ?? 0,
    }));
}

function parseAudio(data: ytInitialPlayerResponse): AudioStreamInfo | undefined {
    const itags = parseAudioFormats(data);
    const isLive = data.videoDetails.isLive || false;
    const preferredItag = isLive ? LIVE_AUDIO_ITAG : AUDIO_ITAG;
    const chosen = itags.find((itag) => itag.formatId === preferredItag);
    if (!chosen) return undefined;

    const durationSeconds = Number(data.videoDetails.lengthSeconds || "0");
    const bytesPerSecond =
        chosen.sizeBytes / (isLive ? 3600 : durationSeconds > 0 ? durationSeconds : 3600);

    return {
        formatId: chosen.formatId,
        codec: chosen.codec,
        bitrate: chosen.bitrate,
        sizeBytes: chosen.sizeBytes,
        bytesPerSecond,
        itags,
    };
}

function toVideoItag(format: AdaptiveFormat): VideoItag {
    return {
        formatId: format.itag,
        codec: parseVideoCodec(format.mimeType),
        fps: format.fps,
    };
}

function getPreferredCodecs(height: number, av1Supported?: boolean): readonly VideoCodec[] {
    if (height <= 1080 || av1Supported === true) return ["av01", "vp9", "avc"];
    return ["vp9", "avc"];
}

function pickVideoFormat(
    formats: AdaptiveFormat[],
    height: number,
    av1Supported?: boolean,
): AdaptiveFormat | undefined {
    const formatsByItag = new Map(formats.map((format) => [format.itag, format]));

    for (const codec of getPreferredCodecs(height, av1Supported)) {
        const preferredItags = VIDEO_ITAGS[codec][height] ?? [];

        for (const itag of preferredItags) {
            const format = formatsByItag.get(itag);
            if (format) return format;
        }

        const matchingCodec = formats.filter(
            (format) => parseVideoCodec(format.mimeType) === codec,
        );
        if (matchingCodec.length === 0) continue;

        const sdrFormat = matchingCodec.find((format) => !format.qualityLabel?.includes("HDR"));
        return sdrFormat ?? matchingCodec[0];
    }

    return formats[0];
}

function chooseVideoFormats(
    data: ytInitialPlayerResponse,
    av1Supported?: boolean,
): ChosenVideoFormat[] {
    const isLive = data.videoDetails.isLive || false;
    const formatsByHeight = new Map<number, AdaptiveFormat[]>();

    for (const format of data.streamingData.adaptiveFormats) {
        if (!format.mimeType?.startsWith("video/")) continue;
        if (getFormatSizeBytes(format, isLive) <= 0) continue;

        const height = getFormatHeight(format);
        if (!height) continue;

        const formats = formatsByHeight.get(height);
        if (formats) {
            if (formats.some((existing) => existing.itag === format.itag)) continue;
            formats.push(format);
        } else formatsByHeight.set(height, [format]);
    }

    const chosenFormats: ChosenVideoFormat[] = [];

    for (const [height, formats] of formatsByHeight) {
        const format = pickVideoFormat(formats, height, av1Supported);
        if (!format) continue;

        chosenFormats.push({
            formatId: format.itag,
            height,
            sizeBytes: getFormatSizeBytes(format, isLive),
            codec: parseVideoCodec(format.mimeType),
            fps: format.fps,
            itags: formats.map(toVideoItag),
        });
    }

    return chosenFormats;
}

export function parseVideoFormats(
    data: ytInitialPlayerResponse,
    av1Supported?: boolean,
): { formats: VodMediaFormat[]; audio?: AudioStreamInfo } {
    const audio = parseAudio(data);
    const durationSeconds = Number(data.videoDetails.lengthSeconds || "0");

    const formats: VodMediaFormat[] = chooseVideoFormats(data, av1Supported)
        .map((format) => ({
            kind: "vod" as const,
            resolution: format.height,
            formatId: format.formatId,
            sizeBytes: format.sizeBytes,
            sizePerSecondBytes: durationSeconds > 0 ? format.sizeBytes / durationSeconds : 0,
            codec: format.codec,
            fps: format.fps,
            itags: format.itags,
        }))
        .toSorted((a, b) => b.resolution - a.resolution);

    return { formats, audio };
}

export function parseLiveFormats(
    data: ytInitialPlayerResponse,
    av1Supported?: boolean,
): { formats: LiveMediaFormat[]; audio?: AudioStreamInfo } {
    const audio = parseAudio(data);

    const formats: LiveMediaFormat[] = chooseVideoFormats(data, av1Supported)
        .map((format) => ({
            kind: "live" as const,
            resolution: format.height,
            sizePerSecondBytes: format.sizeBytes / 3600,
            formatId: format.formatId,
            codec: format.codec,
            fps: format.fps,
            itags: format.itags,
        }))
        .toSorted((a, b) => b.resolution - a.resolution);

    return { formats, audio };
}
