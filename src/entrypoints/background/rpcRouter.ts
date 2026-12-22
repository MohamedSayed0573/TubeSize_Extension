import type { MediaEstimate, PlaylistEstimate } from "@app-types/platforms.types";
import type {
    EstimateMediaMessage,
    EstimatePlaylistMessage,
    PageVideo,
    VideoKey,
} from "@app-types/types";

import { onBackgroundMessage, toBackgroundResponse } from "@/messaging";

import { isExtensionUrl } from "./usage";

interface RpcHandlers {
    estimateMedia: (data: EstimateMediaMessage) => Promise<MediaEstimate>;
    estimatePlaylist: (data: EstimatePlaylistMessage) => Promise<PlaylistEstimate | null>;
    addUsage: (sender: chrome.runtime.MessageSender, bytes: unknown) => Promise<null>;
    clearUsage: () => Promise<null>;
    importUsage: (jsonText: string) => Promise<null>;
    scanTabVideos: (tabId: number) => Promise<PageVideo[]>;
    backfillVideoMetadata: (videoKeys: VideoKey[]) => Promise<null>;
}

/** Content scripts share the message channel, but only extension pages may replace usage. */
function assertExtensionPage(sender: chrome.runtime.MessageSender): void {
    if (!isExtensionUrl(sender.url)) throw new Error("Only extension pages can change usage");
}

export function attachRpcRouter(handlers: RpcHandlers): void {
    onBackgroundMessage("estimateMedia", ({ data }) =>
        toBackgroundResponse(() => handlers.estimateMedia(data), { defaultErrorCode: "unknown" }),
    );
    onBackgroundMessage("estimatePlaylist", ({ data }) =>
        toBackgroundResponse(() => handlers.estimatePlaylist(data), {
            defaultErrorCode: "unknown",
        }),
    );
    onBackgroundMessage("addUsage", ({ data, sender }) =>
        toBackgroundResponse(() => handlers.addUsage(sender, data.bytes), { logError: true }),
    );
    onBackgroundMessage("clearUsage", ({ sender }) =>
        toBackgroundResponse(async () => {
            assertExtensionPage(sender);
            return await handlers.clearUsage();
        }),
    );
    onBackgroundMessage("importUsage", ({ data, sender }) =>
        toBackgroundResponse(async () => {
            assertExtensionPage(sender);
            return await handlers.importUsage(data.jsonText);
        }),
    );
    onBackgroundMessage("scanTabVideos", ({ data }) =>
        toBackgroundResponse(() => handlers.scanTabVideos(data.tabId)),
    );
    onBackgroundMessage("backfillVideoMetadata", ({ data }) =>
        toBackgroundResponse(() => handlers.backfillVideoMetadata(data.videoKeys)),
    );
}
