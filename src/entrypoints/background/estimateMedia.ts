import type { MediaEstimate } from "@app-types/platforms.types";
import type { EstimateMediaMessage } from "@app-types/types";
import { MediaEstimateError } from "@shared/domain/mediaEstimateError";
import { parsePlatformMediaUrl } from "@shared/domain/platformUrl";
import { Effect } from "effect";

import { failWith } from "./media";
import { estimateGenericMedia, estimatePlatformMedia } from "./platforms";

function dispatchEstimate(
    message: EstimateMediaMessage,
): Effect.Effect<MediaEstimate, MediaEstimateError> {
    if (message.kind === "generic") return estimateGenericMedia(message.source, message.title);

    const matched = parsePlatformMediaUrl(message.url, { includeEmbeds: true });
    if (!matched) {
        return failWith("unsupported_url", "Unsupported or non-media URL");
    }

    return estimatePlatformMedia(matched.parsed, {
        isFromPopup: message.isFromPopup ?? true,
        html: message.html,
        av1Supported: message.av1Supported,
    });
}

const cancellable = new Map<string, AbortController>();

function runEstimate(message: EstimateMediaMessage): Promise<MediaEstimate> {
    const requestId = message.kind === "platform" ? message.requestId : undefined;
    if (requestId === undefined) return Effect.runPromise(dispatchEstimate(message));

    const controller = new AbortController();
    cancellable.set(requestId, controller);
    return Effect.runPromise(dispatchEstimate(message), { signal: controller.signal }).finally(() =>
        cancellable.delete(requestId),
    );
}

export function cancelEstimate(requestId: string): void {
    cancellable.get(requestId)?.abort();
}

export async function estimateMedia(message: EstimateMediaMessage): Promise<MediaEstimate> {
    const estimate = await runEstimate(message);
    if (estimate.formats.length === 0) {
        throw new MediaEstimateError("no_formats", "No video formats found for this video");
    }

    return estimate;
}
