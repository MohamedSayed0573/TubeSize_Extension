import type {
    DisplayFormat,
    EstimateSource,
    MediaEstimate,
    PlaylistEstimate,
    VodMediaFormat,
} from "@app-types/platforms.types";
import { getPlatformDisplayName } from "@shared/domain/platformUrl";
import { humanizeDuration } from "@shared/utils/humanize";

import { getLanguage } from "@/i18n/language";
import { t } from "@/i18n/t";

export type FormatProjectionOptions = {
    includeAudio?: boolean;
};

const MIN_RATE_DURATION_SECONDS = 60;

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
        const hideRate =
            tier.durationSeconds < MIN_RATE_DURATION_SECONDS || sizePerSecondBytes <= 0;
        return {
            kind: "vod",
            key: tier.resolution,
            resolution: tier.resolution,
            videoCount: tier.videoCount,
            sizeBytes,
            sizePerSecondBytes,
            resolutionLabel: tier.resolution > 0 ? `${tier.resolution}p` : t("common_video"),
            ...(partialLabel !== undefined && { partialLabel }),
            ...(hideRate && { hideRate: true }),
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
            const hideRate =
                Boolean(estimate.isShorts) ||
                estimate.durationSeconds < MIN_RATE_DURATION_SECONDS ||
                totalRate <= 0;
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

const STANDARD_RESOLUTIONS = [144, 240, 360, 480, 720, 1080, 1440, 2160, 4320] as const;
const STANDARD_RESOLUTION_SNAP_PX = 2;

export function resolveNominalResolution(
    width: number | undefined,
    height: number | undefined,
): number | undefined {
    if (height === undefined || !Number.isFinite(height) || height <= 0) return undefined;
    if (width === undefined || !Number.isFinite(width) || width <= 0) return Math.round(height);

    const shortSide = Math.min(width, height);
    const longSide = Math.max(width, height);
    const equivalent16x9Height = Math.round((longSide * 9) / 16);
    const nominal = Math.max(Math.round(shortSide), equivalent16x9Height);

    const snapped = STANDARD_RESOLUTIONS.find(
        (tier) => Math.abs(nominal - tier) <= STANDARD_RESOLUTION_SNAP_PX,
    );
    return snapped ?? nominal;
}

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
    siteLabel: string | undefined,
): string {
    if (platform === "generic") {
        return siteLabel ? t("popup_platformVideo", [siteLabel]) : t("popup_genericVideo");
    }
    const platformName = getPlatformDisplayName(platform);
    return contentType === "live"
        ? t("popup_platformLive", [platformName])
        : t("popup_platformVideo", [platformName]);
}

// `siteLabel` names the tab's site for untitled generic videos (e.g. "Facebook Video").
export function formatEstimateHeader(estimate: MediaEstimate, siteLabel?: string): HeaderViewData {
    const language = getLanguage();
    const fallbackTitle = formatFallbackTitle(estimate.platform, estimate.contentType, siteLabel);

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
