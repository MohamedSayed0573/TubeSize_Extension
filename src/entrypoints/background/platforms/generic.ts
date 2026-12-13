import type { AudioStreamInfo, MediaEstimate, VodMediaEstimate } from "@app-types/platforms.types";
import type { GenericVideoSource } from "@app-types/types";
import { MediaEstimateError } from "@shared/domain/mediaEstimateError";

import { estimateGenericDash } from "@/entrypoints/background/media";
import { estimateGenericHls } from "@/entrypoints/background/media";
import { probeContentLength } from "@/entrypoints/background/media";

export type DirectVideoOptions = {
    title?: string;
};

function isPositiveFinite(value: number | undefined): value is number {
    return value !== undefined && Number.isFinite(value) && value > 0;
}

// Reuses a size observed from Content-Range before probing the network.
async function resolveTrackSize(url: string, knownSizeBytes: number | undefined) {
    if (isPositiveFinite(knownSizeBytes)) return knownSizeBytes;
    return probeContentLength(url, { credentials: "include", tryHead: true });
}

export async function estimateDirectVideo(
    source: Extract<GenericVideoSource, { kind: "direct" }>,
    options: DirectVideoOptions = {},
): Promise<VodMediaEstimate> {
    const [sizeBytes, audioSizeBytes] = await Promise.all([
        resolveTrackSize(source.url, source.sizeBytes),
        source.audio ? resolveTrackSize(source.audio.url, source.audio.sizeBytes) : undefined,
    ]);
    if (sizeBytes === undefined) {
        throw new MediaEstimateError("no_formats", "Could not determine direct video file size");
    }

    const durationSeconds = isPositiveFinite(source.durationSeconds) ? source.durationSeconds : 0;
    const resolution = isPositiveFinite(source.videoHeight) ? Math.round(source.videoHeight) : 0;
    const audio: AudioStreamInfo | undefined = isPositiveFinite(audioSizeBytes)
        ? {
              formatId: 0,
              sizeBytes: audioSizeBytes,
              bytesPerSecond: durationSeconds > 0 ? audioSizeBytes / durationSeconds : 0,
              ...(durationSeconds > 0
                  ? { bitrate: Math.round((audioSizeBytes * 8) / durationSeconds) }
                  : undefined),
              itags: [],
          }
        : undefined;

    return {
        platform: "generic",
        contentType: "vod",
        ...(options.title ? { title: options.title } : undefined),
        durationSeconds,
        formats: [
            {
                kind: "vod",
                resolution,
                sizeBytes,
                sizePerSecondBytes: durationSeconds > 0 ? sizeBytes / durationSeconds : 0,
            },
        ],
        ...(audio ? { audio } : undefined),
    };
}

export function estimateGenericMedia(
    source: GenericVideoSource,
    title?: string,
): Promise<MediaEstimate> {
    switch (source.kind) {
        case "hls":
            return estimateGenericHls(source.url, {
                durationSeconds: source.durationSeconds,
                title,
            });
        case "dash":
            return estimateGenericDash(source.url, {
                durationSeconds: source.durationSeconds,
                title,
            });
        case "direct":
            return estimateDirectVideo(source, { title });
        default: {
            const exhaustive: never = source;
            return exhaustive;
        }
    }
}
