import type { MediaEstimateErrorCode } from "@lib/mediaEstimateError";

import type { PlatformId } from "./types";

export type VideoCodec = "av01" | "vp9" | "avc";

export type VideoItag = {
    formatId: number;
    codec?: VideoCodec;
    fps?: number;
};

export type AudioCodec = "opus" | "aac" | "vorbis";

export type AudioItag = {
    formatId: number;
    codec?: AudioCodec;
    bitrate?: number;
    sizeBytes: number;
};

export type AudioStreamInfo = {
    formatId: number;
    codec?: AudioCodec;
    bitrate?: number;
    sizeBytes: number;
    bytesPerSecond: number;
    itags: AudioItag[];
};

type MediaFormatBase = {
    resolution: number;
    sizePerSecondBytes: number;
    codec?: VideoCodec;
    formatId?: number;
    fps?: number;
    itags?: VideoItag[];
};

export type VodMediaFormat = MediaFormatBase & {
    kind: "vod";
    sizeBytes: number;
};

export type LiveMediaFormat = MediaFormatBase & {
    kind: "live";
};

export type DisplayFormat = (VodMediaFormat | LiveMediaFormat) & {
    key: string | number;
    hideRate?: boolean;
};

export type EstimateSource = PlatformId | "generic";

type MediaEstimateBase = {
    platform: EstimateSource;
    title?: string;
    channelName?: string;
    channelUrl?: string;
    thumbnailUrl?: string;
    audio?: AudioStreamInfo;
};

export type VodMediaEstimate = MediaEstimateBase & {
    contentType: "vod";
    formats: VodMediaFormat[];
    durationSeconds: number;
    isShorts?: boolean;
};

export type LiveMediaEstimate = MediaEstimateBase & {
    contentType: "live";
    formats: LiveMediaFormat[];
};

export type MediaEstimate = VodMediaEstimate | LiveMediaEstimate;

export type PlaylistScope = "all" | "remaining";
export type PlaylistEstimateStatus = "running" | "complete" | "paused_rate_limited";

export type PlaylistBucket = {
    itemCount: number;
    estimatedCount: number;
    estimate?: VodMediaEstimate;
    fallbackCounts: Record<number, number>;
};

type PlaylistCounts = {
    discovered: number;
    declaredTotal?: number;
    estimated: number;
    watched: number;
    skipped: number;
    skipReasons: Partial<Record<MediaEstimateErrorCode, number>>;
    truncated: boolean;
};

export type PlaylistEstimateSnapshot = {
    playlistId: string;
    status: PlaylistEstimateStatus;
    title?: string;
    channelName?: string;
    thumbnailUrl?: string;
    currentVideoId?: string;
    currentIndex?: number;
    nextPollMs?: number;
    counts: PlaylistCounts;
    buckets: Record<PlaylistScope, PlaylistBucket>;
};
