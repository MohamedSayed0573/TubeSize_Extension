import type {
    PlaylistEstimate,
    PlaylistFormatTier,
    VodMediaFormat,
} from "@app-types/platforms.types";
import type { EstimatePlaylistMessage } from "@app-types/types";
import { getAv1Support } from "@lib/codecSupport";
import { isMediaEstimateErrorCode, MediaEstimateError } from "@lib/mediaEstimateError";
import { extractYoutubePlaylistId } from "@lib/platformUrl";

import { type BackgroundResponse, sendBackgroundMessage } from "@/messaging";

export type PlaylistTransport = (
    message: EstimatePlaylistMessage,
) => Promise<BackgroundResponse<PlaylistEstimate | null>>;

export function projectPlaylistFormats(
    tiers: readonly PlaylistFormatTier[],
    options?: { includeAudio?: boolean },
): Array<VodMediaFormat & { key: number; videoCount: number; hideRate?: boolean }> {
    const includeAudio = options?.includeAudio ?? true;
    return tiers.map((t) => {
        const sizeBytes = t.videoSizeBytes + (includeAudio ? t.audioSizeBytes : 0);
        const sizePerSecondBytes = t.durationSeconds > 0 ? sizeBytes / t.durationSeconds : 0;
        return {
            kind: "vod",
            key: t.resolution,
            resolution: t.resolution,
            videoCount: t.videoCount,
            sizeBytes,
            sizePerSecondBytes,
            ...(sizePerSecondBytes <= 0 && { hideRate: true }),
        };
    });
}

export async function requestPlaylistEstimate(
    url: string,
    options?: { intent?: "peek" | "start"; transport?: PlaylistTransport },
): Promise<PlaylistEstimate | null> {
    if (!extractYoutubePlaylistId(url)) {
        throw new MediaEstimateError("unsupported_url", "Unsupported or non-playlist URL");
    }
    const transport = options?.transport ?? ((m) => sendBackgroundMessage("estimatePlaylist", m));
    const av1Supported = await getAv1Support().catch(() => undefined);
    const res = await transport({
        url,
        ...(options?.intent && { intent: options.intent }),
        ...(av1Supported !== undefined && { av1Supported }),
    });
    if (!res.success) {
        throw new MediaEstimateError(
            isMediaEstimateErrorCode(res.errorCode) ? res.errorCode : "unknown",
            res.message,
        );
    }
    return res.data;
}
