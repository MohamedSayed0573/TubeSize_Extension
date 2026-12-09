import type { AudioCodec, VideoCodec } from "@app-types/platforms.types";

export function parseVideoCodec(codecsOrMimeType: string | undefined): VideoCodec | undefined {
    const normalized = codecsOrMimeType?.toLowerCase();
    if (!normalized) return undefined;
    if (normalized.includes("av01")) return "av01";
    if (normalized.includes("vp9") || normalized.includes("vp09")) return "vp9";
    if (normalized.includes("avc1") || normalized.includes("avc3")) return "avc";
    return undefined;
}

export function parseAudioCodec(codecsOrMimeType: string | undefined): AudioCodec | undefined {
    const normalized = codecsOrMimeType?.toLowerCase();
    if (!normalized) return undefined;
    if (normalized.includes("opus")) return "opus";
    if (normalized.includes("mp4a")) return "aac";
    if (normalized.includes("vorbis")) return "vorbis";
    return undefined;
}
