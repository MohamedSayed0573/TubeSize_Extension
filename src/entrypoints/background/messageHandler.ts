import type { AddUsageMessage } from "@app-types/types";
import { toOrigin } from "@lib/domain";
import { isMediaEstimateError, type MediaEstimateErrorCode } from "@lib/mediaEstimateError";

import { onBackgroundMessage, type BackgroundResponse } from "@/messaging";

import { estimateMedia } from "./estimateMedia";
import { createPlaylistEstimator, type PlaylistEstimator } from "./estimatePlaylist";
import { createManifestObserver, type ManifestObserver } from "./pageVideos/manifestObserver";
import { scanTabVideos } from "./pageVideos/scanTabVideos";
import { createUsageTracker, isExtensionUrl, type UsageTracker } from "./usage";

const MAX_USAGE_REPORT_BYTES = 1_000_000_000_000;

function isValidUsageBytes(usage: unknown): usage is number {
    return (
        typeof usage === "number" &&
        Number.isFinite(usage) &&
        usage > 0 &&
        usage <= MAX_USAGE_REPORT_BYTES
    );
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

async function recordUsageFromTab(
    usageTracker: Pick<UsageTracker, "recordTabUsage">,
    message: AddUsageMessage,
    sender: chrome.runtime.MessageSender,
): Promise<null> {
    const tabUrl = sender.tab?.url;
    const frameUrl = sender.url;
    if (isExtensionUrl(tabUrl) || isExtensionUrl(frameUrl)) return null;

    const originUrl = tabUrl || frameUrl;
    if (!originUrl) throw new Error("No origin in handleAddUsage");

    const { bytes } = message;
    if (!isValidUsageBytes(bytes)) throw new Error("Invalid usage bytes");

    if (!toOrigin(originUrl)) throw new Error("Invalid origin in handleAddUsage");

    await usageTracker.recordTabUsage(originUrl, bytes, frameUrl);
    return null;
}

export function attachMessageHandler(
    usageTracker: Pick<UsageTracker, "recordTabUsage"> = createUsageTracker(),
    manifestObserver: ManifestObserver = createManifestObserver(),
    playlistEstimator: PlaylistEstimator = createPlaylistEstimator(),
): () => void {
    const unsubscribers = [
        onBackgroundMessage("estimateMedia", ({ data }) =>
            toBackgroundResponse(() => estimateMedia(data), { defaultErrorCode: "unknown" }),
        ),
        onBackgroundMessage("estimatePlaylist", ({ data, sender }) =>
            toBackgroundResponse(() => playlistEstimator.handle(data, sender.tab?.id), {
                defaultErrorCode: "unknown",
            }),
        ),
        onBackgroundMessage("addUsage", ({ data, sender }) =>
            toBackgroundResponse(() => recordUsageFromTab(usageTracker, data, sender), {
                logError: true,
            }),
        ),
        onBackgroundMessage("scanTabVideos", ({ data }) =>
            toBackgroundResponse(() => scanTabVideos(data.tabId, manifestObserver)),
        ),
    ];

    return () => {
        for (const unsubscribe of unsubscribers) unsubscribe();
    };
}
