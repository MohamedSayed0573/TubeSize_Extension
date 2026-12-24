import type { MediaEstimate, VodMediaEstimate } from "@app-types/platforms.types";
import type { GenericVideoSource } from "@app-types/types";
import type { MediaEstimateError } from "@shared/domain/mediaEstimateError";
import { Effect } from "effect";

import {
    estimateGenericDash,
    estimateGenericHls,
    failWith,
    probeContentLength,
} from "@/entrypoints/background/media";

export type DirectVideoOptions = {
    title?: string;
};

export const estimateDirectVideo = Effect.fnUntraced(function* (
    source: Extract<GenericVideoSource, { kind: "direct" }>,
    options: DirectVideoOptions = {},
): Effect.fn.Return<VodMediaEstimate, MediaEstimateError> {
    const sizeBytes = yield* probeContentLength(source.url, {
        credentials: "include",
        tryHead: true,
    });
    if (sizeBytes === undefined) {
        return yield* failWith("no_formats", "Could not determine direct video file size");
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
});

export function estimateGenericMedia(
    source: GenericVideoSource,
    title?: string,
): Effect.Effect<MediaEstimate, MediaEstimateError> {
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
