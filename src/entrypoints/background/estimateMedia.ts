import type { MediaEstimate } from "@app-types/platforms.types";
import type { EstimateMediaMessage } from "@app-types/types";
import { MediaEstimateError } from "@lib/mediaEstimateError";
import { parseEmbeddedPlatformUrl, parsePlatformUrl } from "@lib/platformUrl";

import { estimateGenericMedia, estimatePlatformMedia } from "./platforms";

export async function estimateMedia(message: EstimateMediaMessage): Promise<MediaEstimate> {
    let estimate: MediaEstimate;

    if (message.generic) {
        estimate = await estimateGenericMedia(message.generic, message.generic.title);
    } else {
        const topLevel = parsePlatformUrl(message.url);
        const parsed =
            topLevel?.kind === "media" ? topLevel : parseEmbeddedPlatformUrl(message.url)?.parsed;
        if (!parsed) {
            throw new MediaEstimateError("unsupported_url", "Unsupported or non-media URL");
        }

        estimate = await estimatePlatformMedia(parsed, {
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
