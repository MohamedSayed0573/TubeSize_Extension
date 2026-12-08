import type {
    DisplayFormat,
    EstimateSource,
    MediaEstimate,
    PlaylistEstimate,
    VodMediaFormat,
} from "@app-types/platforms.types";
import type { PageVideo } from "@app-types/types";
import { getAv1Support } from "@lib/codecSupport";
import { humanizeDuration } from "@lib/humanize";
import { isMediaEstimateErrorCode, MediaEstimateError } from "@lib/mediaEstimateError";
import {
    extractYoutubePlaylistId,
    getPlatformDisplayName,
    parsePlatformUrl,
} from "@lib/platformUrl";

import { getLanguage } from "@/i18n/language";
import { t } from "@/i18n/t";
import { type BackgroundResponse, sendBackgroundMessage } from "@/messaging";

export type EstimateMediaOptions = {
    html?: string;
    isFromPopup?: boolean;
};

export type FormatProjectionOptions = {
    includeAudio?: boolean;
};

export type HeaderViewData = {
    title: string;
    duration?: string;
    isLive?: boolean;
};

type PlaylistDisplayFormat = VodMediaFormat & {
    key: number;
    videoCount: number;
    hideRate?: boolean;
    resolutionLabel: string;
    partialLabel?: string;
};

type PlaylistSummaryView = {
    formats: PlaylistDisplayFormat[];
    noteText?: string;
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

export async function requestMediaEstimate(
    url: string,
    options?: EstimateMediaOptions,
): Promise<MediaEstimate> {
    const parsed = parsePlatformUrl(url);
    if (parsed?.kind !== "media") {
        throw new MediaEstimateError("unsupported_url", "Unsupported or non-media URL");
    }

    const av1Supported = await detectAv1Support();

    const response = await sendBackgroundMessage("estimateMedia", {
        url,
        isFromPopup: options?.isFromPopup,
        html: options?.html,
        av1Supported,
    });

    return unwrapEstimateResponse(response);
}

export async function requestPageVideoEstimate(
    video: Pick<PageVideo, "source" | "title">,
): Promise<MediaEstimate> {
    if (video.source.kind === "platform-embed") {
        const av1Supported = await detectAv1Support();
        const response = await sendBackgroundMessage("estimateMedia", {
            url: video.source.url,
            isFromPopup: true,
            av1Supported,
        });
        return unwrapEstimateResponse(response);
    }

    const response = await sendBackgroundMessage("estimateMedia", {
        url: video.source.url,
        isFromPopup: true,
        generic: {
            ...video.source,
            ...(video.title ? { title: video.title } : undefined),
        },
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

export function projectPlaylistSummary(
    estimate: PlaylistEstimate,
    options?: FormatProjectionOptions,
): PlaylistSummaryView {
    const includeAudio = options?.includeAudio ?? true;
    const total = estimate.counts.estimated;
    const formats: PlaylistDisplayFormat[] = estimate.formats.map((tier) => {
        const sizeBytes = tier.videoSizeBytes + (includeAudio ? tier.audioSizeBytes : 0);
        const sizePerSecondBytes = tier.durationSeconds > 0 ? sizeBytes / tier.durationSeconds : 0;
        const partialLabel =
            total > 0 && tier.videoCount < total
                ? t("playlist_partialTier", [tier.videoCount, total])
                : undefined;
        return {
            kind: "vod",
            key: tier.resolution,
            resolution: tier.resolution,
            videoCount: tier.videoCount,
            sizeBytes,
            sizePerSecondBytes,
            resolutionLabel: tier.resolution > 0 ? `${tier.resolution}p` : t("common_video"),
            ...(partialLabel !== undefined && { partialLabel }),
            ...(sizePerSecondBytes <= 0 && { hideRate: true }),
        };
    });

    const notes = [
        estimate.counts.skipped > 0 && t("playlist_skippedNote", [estimate.counts.skipped]),
        estimate.counts.truncated && t("playlist_truncatedNote", [estimate.counts.discovered]),
    ].filter((note): note is string => Boolean(note));

    return {
        formats,
        ...(notes.length > 0 && { noteText: notes.join(" · ") }),
    };
}

export function projectEstimateFormats(
    estimate: MediaEstimate,
    options?: FormatProjectionOptions,
): DisplayFormat[] {
    const includeAudio = options?.includeAudio ?? true;
    const audio = includeAudio ? estimate.audio : undefined;
    const audioSizeBytes = audio?.sizeBytes ?? 0;
    const audioBytesPerSecond = audio?.bytesPerSecond ?? 0;

    if (estimate.contentType === "vod") {
        return estimate.formats.map((format) => {
            const totalRate = format.sizePerSecondBytes + audioBytesPerSecond;
            const hideRate = Boolean(estimate.isShorts) || totalRate <= 0;
            return {
                ...format,
                key: format.formatId ?? format.resolution,
                sizeBytes: format.sizeBytes + audioSizeBytes,
                sizePerSecondBytes: totalRate,
                ...(hideRate && { hideRate: true }),
            };
        });
    }

    return estimate.formats.map((format) => ({
        ...format,
        key: format.formatId ?? format.resolution,
        sizePerSecondBytes: format.sizePerSecondBytes + audioBytesPerSecond,
    }));
}

export const HOVER_PREVIEW_RESOLUTIONS = [1080, 720, 480, 360] as const;

export function selectHoverPreviewFormats(estimate: MediaEstimate): DisplayFormat[] {
    const projected = projectEstimateFormats(estimate);
    const selected: DisplayFormat[] = [];

    for (const resolution of HOVER_PREVIEW_RESOLUTIONS) {
        const match = projected.find((format) => format.resolution === resolution);
        if (match) {
            selected.push(match);
        }
    }

    if (selected.length > 0) {
        return selected;
    }

    return projected.slice(0, HOVER_PREVIEW_RESOLUTIONS.length);
}

function formatFallbackTitle(
    platform: EstimateSource,
    contentType: MediaEstimate["contentType"],
): string {
    if (platform === "generic") {
        return t("popup_genericVideo");
    }
    const platformName = getPlatformDisplayName(platform);
    return contentType === "live"
        ? t("popup_platformLive", [platformName])
        : t("popup_platformVideo", [platformName]);
}

export function formatEstimateHeader(estimate: MediaEstimate): HeaderViewData {
    const language = getLanguage();
    const fallbackTitle = formatFallbackTitle(estimate.platform, estimate.contentType);

    if (estimate.contentType === "live") {
        return {
            title: estimate.channelName || estimate.title || fallbackTitle,
            isLive: true,
        };
    }

    return {
        title: estimate.title || fallbackTitle,
        duration:
            estimate.durationSeconds > 0
                ? humanizeDuration(estimate.durationSeconds * 1000, language)
                : undefined,
    };
}

export function formatPlaylistHeader(
    estimate: PlaylistEstimate | null,
    options: { includeDuration?: boolean } = {},
): HeaderViewData {
    const durationSeconds = options.includeDuration ? estimate?.durationSeconds : undefined;
    return {
        title: estimate?.title || t("playlist_label"),
        duration:
            durationSeconds && durationSeconds > 0
                ? humanizeDuration(durationSeconds * 1000, getLanguage())
                : undefined,
    };
}
