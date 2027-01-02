import type { MediaEstimate, PlaylistEstimate } from "@app-types/platforms.types";
import type {
    EstimateMediaMessage,
    EstimatePlaylistMessage,
    PageVideo,
    PlaylistProgress,
    PageDownload,
    Traffic,
    UsageDeletion,
    VideoKey,
} from "@app-types/types";

import { onBackgroundMessage, toBackgroundResponse } from "@/messaging";

import { isExtensionUrl } from "./usage";

interface RpcHandlers {
    estimateMedia: (data: EstimateMediaMessage) => Promise<MediaEstimate>;
    cancelEstimate: (requestId: string) => void;
    estimatePlaylist: (data: EstimatePlaylistMessage) => Promise<PlaylistEstimate | null>;
    getPlaylistProgress: (url: string) => PlaylistProgress | null;
    addUsage: (sender: chrome.runtime.MessageSender, traffic: Traffic) => Promise<null>;
    addPageDownload: (
        sender: chrome.runtime.MessageSender,
        download: PageDownload,
    ) => Promise<null>;
    addCancelledDownload: (
        sender: chrome.runtime.MessageSender,
        download: PageDownload,
    ) => Promise<null>;
    clearUsage: () => Promise<null>;
    deleteUsage: (deletion: UsageDeletion) => Promise<null>;
    importUsage: (jsonText: string) => Promise<null>;
    scanTabVideos: (tabId: number) => Promise<PageVideo[]>;
    backfillVideoMetadata: (videoKeys: VideoKey[]) => Promise<null>;
}

export function respondToExtensionPage(
    sender: chrome.runtime.MessageSender,
    resolve: () => Promise<null>,
) {
    return toBackgroundResponse(async () => {
        if (!isExtensionUrl(sender.url)) throw new Error("Only extension pages can change usage");
        return await resolve();
    });
}

export function attachRpcRouter(handlers: RpcHandlers): void {
    onBackgroundMessage("estimateMedia", ({ data }) =>
        toBackgroundResponse(() => handlers.estimateMedia(data), { defaultErrorCode: "unknown" }),
    );
    onBackgroundMessage("cancelEstimate", ({ data }) =>
        toBackgroundResponse(async () => {
            handlers.cancelEstimate(data.requestId);
            return null;
        }),
    );
    onBackgroundMessage("estimatePlaylist", ({ data }) =>
        toBackgroundResponse(() => handlers.estimatePlaylist(data), {
            defaultErrorCode: "unknown",
        }),
    );
    onBackgroundMessage("getPlaylistProgress", ({ data }) =>
        toBackgroundResponse(async () => handlers.getPlaylistProgress(data.url)),
    );
    onBackgroundMessage("addUsage", ({ data, sender }) =>
        toBackgroundResponse(() => handlers.addUsage(sender, data), { logError: true }),
    );
    onBackgroundMessage("addPageDownload", ({ data, sender }) =>
        toBackgroundResponse(() => handlers.addPageDownload(sender, data), {
            logError: true,
        }),
    );
    onBackgroundMessage("addCancelledDownload", ({ data, sender }) =>
        toBackgroundResponse(() => handlers.addCancelledDownload(sender, data), {
            logError: true,
        }),
    );
    onBackgroundMessage("clearUsage", ({ sender }) =>
        respondToExtensionPage(sender, handlers.clearUsage),
    );
    onBackgroundMessage("deleteUsage", ({ data, sender }) =>
        respondToExtensionPage(sender, () => handlers.deleteUsage(data)),
    );
    onBackgroundMessage("importUsage", ({ data, sender }) =>
        respondToExtensionPage(sender, () => handlers.importUsage(data.jsonText)),
    );
    onBackgroundMessage("scanTabVideos", ({ data }) =>
        toBackgroundResponse(() => handlers.scanTabVideos(data.tabId)),
    );
    onBackgroundMessage("backfillVideoMetadata", ({ data }) =>
        toBackgroundResponse(() => handlers.backfillVideoMetadata(data.videoKeys)),
    );
}
