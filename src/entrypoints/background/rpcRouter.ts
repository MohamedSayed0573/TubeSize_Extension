import type { MediaEstimate, PlaylistEstimate } from "@app-types/platforms.types";
import type {
    EstimateMediaMessage,
    EstimatePlaylistMessage,
    PageVideo,
    VideoKey,
} from "@app-types/types";

import { onBackgroundMessage, toBackgroundResponse } from "@/messaging";

interface RpcHandlers {
    estimateMedia: (data: EstimateMediaMessage) => Promise<MediaEstimate>;
    estimatePlaylist: (data: EstimatePlaylistMessage) => Promise<PlaylistEstimate | null>;
    addUsage: (sender: chrome.runtime.MessageSender, bytes: unknown) => Promise<null>;
    clearUsage: () => Promise<null>;
    importUsage: (jsonText: string) => Promise<null>;
    scanTabVideos: (tabId: number) => Promise<PageVideo[]>;
    backfillVideoMetadata: (videoKeys: VideoKey[]) => Promise<null>;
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
    onBackgroundMessage("clearUsage", () => toBackgroundResponse(() => handlers.clearUsage()));
    onBackgroundMessage("importUsage", ({ data }) =>
        toBackgroundResponse(() => handlers.importUsage(data.jsonText)),
    );
    onBackgroundMessage("scanTabVideos", ({ data }) =>
        toBackgroundResponse(() => handlers.scanTabVideos(data.tabId)),
    );
    onBackgroundMessage("backfillVideoMetadata", ({ data }) =>
        toBackgroundResponse(() => handlers.backfillVideoMetadata(data.videoKeys)),
    );
}
