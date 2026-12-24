import type { MediaEstimate, PlaylistEstimate } from "@app-types/platforms.types";
import type { PageVideo, PlaylistProgress } from "@app-types/types";
import { isMediaEstimateErrorCode, MediaEstimateError } from "@shared/domain/mediaEstimateError";
import { extractYoutubePlaylistId, parsePlatformMediaUrl } from "@shared/domain/platformUrl";
import { getAv1Support } from "@shared/extension/codecSupport";

import { type BackgroundResponse, sendBackgroundMessage } from "@/messaging";

export type EstimateMediaOptions = {
    html?: string;
    isFromPopup?: boolean;
    /** Aborting tells the background to stop working on this estimate. */
    signal?: AbortSignal;
};

function unwrapEstimateResponse<T>(response: BackgroundResponse<T>): T {
    if (!response.success) {
        const code = isMediaEstimateErrorCode(response.errorCode) ? response.errorCode : "unknown";
        throw new MediaEstimateError(code, response.message);
    }
    return response.data;
}

async function detectAv1Support(): Promise<boolean | undefined> {
    try {
        return await getAv1Support();
    } catch (err) {
        console.error("Failed to detect AV1 support", err);
        return undefined;
    }
}

async function sendPlatformEstimate(
    url: string,
    options?: EstimateMediaOptions,
): Promise<MediaEstimate> {
    const av1Supported = await detectAv1Support();
    const signal = options?.signal;
    signal?.throwIfAborted();

    const requestId = signal && crypto.randomUUID();
    const cancel = () => {
        if (requestId) sendBackgroundMessage("cancelEstimate", { requestId }).catch(console.error);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
        const response = await sendBackgroundMessage("estimateMedia", {
            kind: "platform",
            url,
            isFromPopup: options?.isFromPopup,
            html: options?.html,
            av1Supported,
            ...(requestId && { requestId }),
        });
        return unwrapEstimateResponse(response);
    } finally {
        signal?.removeEventListener("abort", cancel);
    }
}

export async function requestMediaEstimate(
    url: string,
    options?: EstimateMediaOptions,
): Promise<MediaEstimate> {
    if (!parsePlatformMediaUrl(url)) {
        throw new MediaEstimateError("unsupported_url", "Unsupported or non-media URL");
    }

    return sendPlatformEstimate(url, options);
}

export async function requestPageVideoEstimate(
    video: Pick<PageVideo, "source" | "title">,
): Promise<MediaEstimate> {
    if (video.source.kind === "platform-embed") {
        return sendPlatformEstimate(video.source.url, { isFromPopup: true });
    }

    const response = await sendBackgroundMessage("estimateMedia", {
        kind: "generic",
        source: video.source,
        ...(video.title ? { title: video.title } : undefined),
    });

    return unwrapEstimateResponse(response);
}

export async function requestPlaylistEstimate(
    url: string,
    options?: { intent?: "peek" | "start" },
): Promise<PlaylistEstimate | null> {
    if (!extractYoutubePlaylistId(url)) {
        throw new MediaEstimateError("unsupported_url", "Unsupported or non-playlist URL");
    }

    const av1Supported = await detectAv1Support();
    const response = await sendBackgroundMessage("estimatePlaylist", {
        url,
        ...(options?.intent && { intent: options.intent }),
        ...(av1Supported !== undefined && { av1Supported }),
    });

    return unwrapEstimateResponse(response);
}

export const PLAYLIST_PROGRESS_POLL_MS = 300;

/** Resolves to `null` when no estimate of this playlist is running or its size is unknown. */
export async function requestPlaylistProgress(url: string): Promise<PlaylistProgress | null> {
    return unwrapEstimateResponse(await sendBackgroundMessage("getPlaylistProgress", { url }));
}
