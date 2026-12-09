import type { MediaEstimate, VodMediaEstimate } from "@app-types/platforms.types";
import type { GenericVideoSource } from "@app-types/types";
import { MediaEstimateError } from "@shared/domain/mediaEstimateError";

import { estimateGenericDash } from "@/entrypoints/background/media";
import { estimateGenericHls } from "@/entrypoints/background/media";
import { probeContentLength } from "@/entrypoints/background/media";

export type DirectVideoOptions = {
    title?: string;
};

export async function estimateDirectVideo(
    source: Extract<GenericVideoSource, { kind: "direct" }>,
    options: DirectVideoOptions = {},
): Promise<VodMediaEstimate> {
    const sizeBytes = await probeContentLength(source.url, {
        credentials: "include",
        tryHead: true,
    });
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
