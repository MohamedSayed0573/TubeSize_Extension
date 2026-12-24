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

export async function estimateMedia(message: EstimateMediaMessage): Promise<MediaEstimate> {
    const estimate = await Effect.runPromise(dispatchEstimate(message));
    if (estimate.formats.length === 0) {
        throw new MediaEstimateError("no_formats", "No video formats found for this video");
    }

    return estimate;
}
