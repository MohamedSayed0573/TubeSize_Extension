import type { MediaEstimate, PlaylistEstimate } from "@app-types/platforms.types";
import type {
    BackfillVideoMetadataMessage,
    EstimateMediaMessage,
    EstimatePlaylistMessage,
    PageDownload,
    PageVideo,
    PlaylistProgress,
    Traffic,
    UsageDeletion,
} from "@app-types/types";
import {
    isMediaEstimateError,
    type MediaEstimateErrorCode,
} from "@shared/domain/mediaEstimateError";
import {
    defineExtensionMessaging,
    type ExtensionMessage,
    type GetDataType,
    type GetReturnType,
    type MaybePromise,
    type Message,
    type RemoveListenerCallback,
    type SendMessageOptions,
} from "@webext-core/messaging";

export type BackgroundResponse<T> =
    | { success: true; data: T }
    | { success: false; message: string; errorCode?: MediaEstimateErrorCode };

export async function toBackgroundResponse<T>(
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

interface BackgroundProtocolMap {
    estimateMedia(data: EstimateMediaMessage): BackgroundResponse<MediaEstimate>;
    cancelEstimate(data: { requestId: string }): BackgroundResponse<null>;
    estimatePlaylist(data: EstimatePlaylistMessage): BackgroundResponse<PlaylistEstimate | null>;
    /** `null` when no run is going, or while its videos are still being listed. */
    getPlaylistProgress(data: { url: string }): BackgroundResponse<PlaylistProgress | null>;
    addUsage(data: Traffic): BackgroundResponse<null>;
    /** The size of the sender's own HTML file, as the browser received it. */
    addPageDownload(data: PageDownload): BackgroundResponse<null>;
    /** What the sender had read of a download that it stopped. */
    addCancelledDownload(data: PageDownload): BackgroundResponse<null>;
    clearUsage(data: undefined): BackgroundResponse<null>;
    deleteUsage(data: UsageDeletion): BackgroundResponse<null>;
    importUsage(data: { jsonText: string }): BackgroundResponse<null>;
    fillSampleUsage(data: undefined): BackgroundResponse<null>;
    scanTabVideos(data: { tabId: number }): BackgroundResponse<PageVideo[]>;
    backfillVideoMetadata(data: BackfillVideoMetadataMessage): BackgroundResponse<null>;
}

interface TabProtocolMap {
    getCurrentResolution(data: undefined): number | undefined;
    /** The popup started this playlist's estimate; the in-page card joins the same run. */
    playlistEstimateStarted(data: { playlistId: string }): void;
}

type ProtocolMap = BackgroundProtocolMap & TabProtocolMap;
type TabTarget = number | SendMessageOptions;

const messenger = defineExtensionMessaging<ProtocolMap>();

export function sendBackgroundMessage<K extends keyof BackgroundProtocolMap>(
    type: K,
    data: GetDataType<ProtocolMap[K]>,
): Promise<GetReturnType<ProtocolMap[K]>> {
    return messenger.sendMessage(type, data);
}

export function onBackgroundMessage<K extends keyof BackgroundProtocolMap>(
    type: K,
    onReceived: (
        message: Message<ProtocolMap, K> & ExtensionMessage,
    ) => void | MaybePromise<GetReturnType<ProtocolMap[K]>>,
): RemoveListenerCallback {
    return messenger.onMessage(type, onReceived);
}

export function sendTabMessage<K extends keyof TabProtocolMap>(
    type: K,
    data: GetDataType<ProtocolMap[K]>,
    target: TabTarget,
): Promise<GetReturnType<ProtocolMap[K]>> {
    return messenger.sendMessage(type, data, target);
}

export function onTabMessage<K extends keyof TabProtocolMap>(
    type: K,
    onReceived: (
        message: Message<ProtocolMap, K> & ExtensionMessage,
    ) => void | MaybePromise<GetReturnType<ProtocolMap[K]>>,
): RemoveListenerCallback {
    return messenger.onMessage(type, onReceived);
}

export function removeAllMessageListeners(): void {
    messenger.removeAllListeners();
}
