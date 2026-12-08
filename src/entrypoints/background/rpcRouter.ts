import type { MediaEstimate, PlaylistEstimate } from "@app-types/platforms.types";
import type { EstimateMediaMessage, EstimatePlaylistMessage, PageVideo } from "@app-types/types";
import { isMediaEstimateError, type MediaEstimateErrorCode } from "@lib/mediaEstimateError";

import { onBackgroundMessage, type BackgroundResponse } from "@/messaging";

interface RpcHandlers {
    estimateMedia: (data: EstimateMediaMessage) => Promise<MediaEstimate>;
    estimatePlaylist: (data: EstimatePlaylistMessage) => Promise<PlaylistEstimate | null>;
    addUsage: (sender: chrome.runtime.MessageSender, bytes: unknown) => Promise<null>;
    scanTabVideos: (tabId: number) => Promise<PageVideo[]>;
}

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

export function attachRpcRouter(handlers: RpcHandlers): () => void {
    const unsubscribers = [
        onBackgroundMessage("estimateMedia", ({ data }) =>
            toBackgroundResponse(() => handlers.estimateMedia(data), {
                defaultErrorCode: "unknown",
            }),
        ),
        onBackgroundMessage("estimatePlaylist", ({ data }) =>
            toBackgroundResponse(() => handlers.estimatePlaylist(data), {
                defaultErrorCode: "unknown",
            }),
        ),
        onBackgroundMessage("addUsage", ({ data, sender }) =>
            toBackgroundResponse(() => handlers.addUsage(sender, data.bytes), {
                logError: true,
            }),
        ),
        onBackgroundMessage("scanTabVideos", ({ data }) =>
            toBackgroundResponse(() => handlers.scanTabVideos(data.tabId)),
        ),
    ];

    return () => {
        for (const unsubscribe of unsubscribers) unsubscribe();
    };
}
