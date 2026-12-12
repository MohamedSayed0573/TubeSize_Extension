import type { MediaEstimate, VodMediaEstimate } from "@app-types/platforms.types";
import type { GenericVideoSource } from "@app-types/types";
import { MediaEstimateError } from "@shared/domain/mediaEstimateError";

import { estimateGenericDash } from "@/entrypoints/background/media";
import { estimateGenericHls } from "@/entrypoints/background/media";
import { probeContentLength } from "@/entrypoints/background/media";

export type DirectVideoOptions = {
    title?: string;
};

const PROGRESSIVE_EXTRA_MIN_BYTES = 64 * 1024;

async function probeDirectTrackSize(url: string): Promise<number | undefined> {
    return probeContentLength(url, {
        credentials: "include",
        tryHead: true,
    });
}

/**
 * MSE-based players expose separate progressive files (typically one video and
 * one audio track). Discovery names the dominant track plus its audio track;
 * every successfully probed extra track is part of the same media item.
 */
async function sumDirectTrackSizes(
    source: Extract<GenericVideoSource, { kind: "direct" }>,
): Promise<number | undefined> {
    const urls = [...new Set([source.url, ...(source.additionalUrls ?? [])])];
    const probed = (
        await Promise.all(
            urls.map(async (url) => ({ url, sizeBytes: await probeDirectTrackSize(url) })),
        )
    ).filter((track): track is { url: string; sizeBytes: number } => track.sizeBytes !== undefined);

    if (probed.length === 0) return undefined;
    if (probed.length === 1) return probed[0]!.sizeBytes;

    const primary =
        probed.find((track) => track.url === urls[0]) ??
        probed.toSorted((a, b) => b.sizeBytes - a.sizeBytes)[0]!;
    const extras = probed.filter(
        (track) => track.url !== primary.url && track.sizeBytes >= PROGRESSIVE_EXTRA_MIN_BYTES,
    );
    return extras.reduce((total, track) => total + track.sizeBytes, primary.sizeBytes);
}

export async function estimateDirectVideo(
    source: Extract<GenericVideoSource, { kind: "direct" }>,
    options: DirectVideoOptions = {},
): Promise<VodMediaEstimate> {
    const sizeBytes = await sumDirectTrackSizes(source);
    if (sizeBytes === undefined) {
        throw new MediaEstimateError("no_formats", "Could not determine direct video file size");
    }

    const durationSeconds =
        source.durationSeconds !== undefined &&
        Number.isFinite(source.durationSeconds) &&
        source.durationSeconds > 0
            ? source.durationSeconds
            : 0;
    const resolution =
        source.videoHeight !== undefined &&
        Number.isFinite(source.videoHeight) &&
        source.videoHeight > 0
            ? Math.round(source.videoHeight)
            : 0;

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
