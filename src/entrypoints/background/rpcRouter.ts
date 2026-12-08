import type { PageVideo } from "@app-types/types";
import { isMediaEstimateError, type MediaEstimateErrorCode } from "@lib/mediaEstimateError";

import { onBackgroundMessage, type BackgroundResponse } from "@/messaging";

import { estimateMedia } from "./estimateMedia";
import { estimatePlaylist } from "./estimatePlaylist";

interface RpcRouterDeps {
    recordSenderUsage: (sender: chrome.runtime.MessageSender, bytes: unknown) => Promise<null>;
    scanTab: (tabId: number) => Promise<PageVideo[]>;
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

export function attachRpcRouter(deps: RpcRouterDeps): () => void {
    const unsubscribers = [
        onBackgroundMessage("estimateMedia", ({ data }) =>
            toBackgroundResponse(() => estimateMedia(data), { defaultErrorCode: "unknown" }),
        ),
        onBackgroundMessage("estimatePlaylist", ({ data }) =>
            toBackgroundResponse(() => estimatePlaylist(data), {
                defaultErrorCode: "unknown",
            }),
        ),
        onBackgroundMessage("addUsage", ({ data, sender }) =>
            toBackgroundResponse(() => deps.recordSenderUsage(sender, data.bytes), {
                logError: true,
            }),
        ),
        onBackgroundMessage("scanTabVideos", ({ data }) =>
            toBackgroundResponse(() => deps.scanTab(data.tabId)),
        ),
    ];

    return () => {
        for (const unsubscribe of unsubscribers) unsubscribe();
    };
}
