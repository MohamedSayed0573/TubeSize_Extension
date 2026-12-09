import type { MediaEstimate } from "@app-types/platforms.types";
import type { EstimateMediaMessage } from "@app-types/types";
import { MediaEstimateError } from "@shared/domain/mediaEstimateError";
import { parsePlatformMediaUrl } from "@shared/domain/platformUrl";

import { estimateGenericMedia, estimatePlatformMedia } from "./platforms";

export async function estimateMedia(message: EstimateMediaMessage): Promise<MediaEstimate> {
    let estimate: MediaEstimate;

    if (message.kind === "generic") {
        estimate = await estimateGenericMedia(message.source, message.title);
    } else {
        const matched = parsePlatformMediaUrl(message.url, { includeEmbeds: true });
        if (!matched) {
            throw new MediaEstimateError("unsupported_url", "Unsupported or non-media URL");
        }

        estimate = await estimatePlatformMedia(matched.parsed, {
            isFromPopup: message.isFromPopup ?? true,
            html: message.html,
            av1Supported: message.av1Supported,
        });
    }

    if (estimate.formats.length === 0) {
        throw new MediaEstimateError("no_formats", "No video formats found for this video");
    }

    return estimate;
}
