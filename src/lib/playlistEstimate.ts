import type {
    PlaylistDisplayFormat,
    PlaylistEstimateSnapshot,
    PlaylistFormatTier,
} from "@app-types/platforms.types";
import type { EstimatePlaylistMessage, PlaylistEstimateIntent } from "@app-types/types";
import { getAv1Support } from "@lib/codecSupport";
import { isMediaEstimateErrorCode, MediaEstimateError } from "@lib/mediaEstimateError";
import { extractYoutubePlaylistId } from "@lib/platformUrl";

import { type BackgroundResponse, sendBackgroundMessage } from "@/messaging";

export type PlaylistTransport = (
    message: EstimatePlaylistMessage,
) => Promise<BackgroundResponse<PlaylistEstimateSnapshot>>;

export type RequestPlaylistEstimateOptions = {
    html?: string;
    intent?: PlaylistEstimateIntent;
    transport?: PlaylistTransport;
};

export type ObservePlaylistEstimateOptions = {
    html?: string;
    intent?: Exclude<PlaylistEstimateIntent, "cancel">;
    signal: AbortSignal;
    transport?: PlaylistTransport;
};

const defaultPlaylistTransport: PlaylistTransport = (message) =>
    sendBackgroundMessage("estimatePlaylist", message);

function addSaturatingBytes(current: number, delta: number): number {
    const base =
        Number.isFinite(current) && current > 0 ? Math.min(current, Number.MAX_SAFE_INTEGER) : 0;
    if (!Number.isFinite(delta) || delta <= 0) return base;
    const remaining = Number.MAX_SAFE_INTEGER - base;
    return delta >= remaining ? Number.MAX_SAFE_INTEGER : base + delta;
}

function unwrapPlaylistResponse(
    response: BackgroundResponse<PlaylistEstimateSnapshot>,
): PlaylistEstimateSnapshot {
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

function waitForPoll(ms: number, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
        const onAbort = () => {
            clearTimeout(timer);
            resolve(false);
        };
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve(true);
        }, ms);
        signal.addEventListener("abort", onAbort, { once: true });
    });
}

export function projectPlaylistFormats(
    tiers: readonly PlaylistFormatTier[],
    options?: { includeAudio?: boolean },
): PlaylistDisplayFormat[] {
    const includeAudio = options?.includeAudio ?? true;

    return tiers.map((tier) => {
        const audioBytes = includeAudio ? tier.audioSizeBytes : 0;
        const sizeBytes = addSaturatingBytes(tier.videoSizeBytes, audioBytes);
        const sizePerSecondBytes = tier.durationSeconds > 0 ? sizeBytes / tier.durationSeconds : 0;
        const hideRate = sizePerSecondBytes <= 0;

        return {
            kind: "vod",
            key: tier.resolution,
            resolution: tier.resolution,
            videoCount: tier.videoCount,
            sizeBytes,
            sizePerSecondBytes,
            ...(hideRate && { hideRate: true }),
        };
    });
}

export async function requestPlaylistEstimate(
    url: string,
    options?: RequestPlaylistEstimateOptions,
): Promise<PlaylistEstimateSnapshot> {
    if (!extractYoutubePlaylistId(url)) {
        throw new MediaEstimateError("unsupported_url", "Unsupported or non-playlist URL");
    }

    const transport = options?.transport ?? defaultPlaylistTransport;
    const av1Supported = options?.intent === "cancel" ? undefined : await detectAv1Support();
    const response = await transport({
        url,
        ...(options?.html !== undefined && { html: options.html }),
        ...(options?.intent !== undefined && { intent: options.intent }),
        ...(av1Supported !== undefined && { av1Supported }),
    });

    return unwrapPlaylistResponse(response);
}

export async function observePlaylistEstimate(
    url: string,
    onSnapshot: (snapshot: PlaylistEstimateSnapshot) => void,
    options: ObservePlaylistEstimateOptions,
): Promise<PlaylistEstimateSnapshot | undefined> {
    const { signal, transport } = options;
    if (signal.aborted) return undefined;

    let firstCall = true;
    let lastSnapshot: PlaylistEstimateSnapshot | undefined;

    const sendCancel = () => {
        void requestPlaylistEstimate(url, { intent: "cancel", transport }).catch(() => undefined);
    };

    while (!signal.aborted) {
        // eslint-disable-next-line no-await-in-loop -- progressive playlist snapshots are polled sequentially
        const snapshot = await requestPlaylistEstimate(url, {
            html: firstCall ? options.html : undefined,
            intent: firstCall ? options.intent : "poll",
            transport,
        });
        firstCall = false;

        if (signal.aborted) {
            if (options.intent !== "peek" || lastSnapshot?.status === "running") {
                sendCancel();
            }
            return lastSnapshot;
        }

        lastSnapshot = snapshot;
        onSnapshot(snapshot);

        if (snapshot.status !== "running" || snapshot.nextPollMs === undefined) {
            return snapshot;
        }

        // eslint-disable-next-line no-await-in-loop -- wait for server-paced poll interval
        const shouldContinue = await waitForPoll(snapshot.nextPollMs, signal);
        if (!shouldContinue) {
            sendCancel();
            return lastSnapshot;
        }
    }

    return lastSnapshot;
}
