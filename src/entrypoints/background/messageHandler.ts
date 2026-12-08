import { isMediaEstimateError, type MediaEstimateErrorCode } from "@lib/mediaEstimateError";

import { onBackgroundMessage, type BackgroundResponse } from "@/messaging";

import { estimateMedia } from "./estimateMedia";
import { createPlaylistEstimator, type PlaylistEstimator } from "./estimatePlaylist";
import { createPageVideoDiscovery, type PageVideoDiscovery } from "./pageVideos";
import { createUsageTracker, type UsageTracker } from "./usage";

async function toBackgroundResponse<T>(
    resolve: () => Promise<T>,
    options?: { logError?: boolean; defaultErrorCode?: MediaEstimateErrorCode },
): Promise<BackgroundResponse<T>> {
    try {
        return { success: true, data: await resolve() };
    } catch (err) {
        if (options?.logError) console.error(err);
        const errorCode = isMediaEstimateError(err) ? err.code : options?.defaultErrorCode;
        return {
            success: false,
            message: err instanceof Error ? err.message : String(err),
            ...(errorCode !== undefined && { errorCode }),
        };
    }
}

export function attachMessageHandler(
    usageTracker: Pick<UsageTracker, "recordSenderUsage"> = createUsageTracker(),
    pageVideoDiscovery: Pick<PageVideoDiscovery, "scanTab"> = createPageVideoDiscovery(),
    playlistEstimator: PlaylistEstimator = createPlaylistEstimator(),
): () => void {
    const unsubscribers = [
        onBackgroundMessage("estimateMedia", ({ data }) =>
            toBackgroundResponse(() => estimateMedia(data), { defaultErrorCode: "unknown" }),
        ),
        onBackgroundMessage("estimatePlaylist", ({ data }) =>
            toBackgroundResponse(() => playlistEstimator.handle(data), {
                defaultErrorCode: "unknown",
            }),
        ),
        onBackgroundMessage("addUsage", ({ data, sender }) =>
            toBackgroundResponse(() => usageTracker.recordSenderUsage(sender, data.bytes), {
                logError: true,
            }),
        ),
        onBackgroundMessage("scanTabVideos", ({ data }) =>
            toBackgroundResponse(() => pageVideoDiscovery.scanTab(data.tabId)),
        ),
    ];

    return () => {
        for (const unsubscribe of unsubscribers) unsubscribe();
    };
}
