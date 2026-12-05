import type { LiveMediaEstimate, VodMediaEstimate } from "@app-types/platforms.types";

export const SAMPLE_YOUTUBE_VOD: VodMediaEstimate = {
    platform: "youtube",
    contentType: "vod",
    title: "Sample video",
    durationSeconds: 120,
    channelName: "Channel",
    formats: [
        {
            kind: "vod",
            formatId: 248,
            resolution: 1080,
            sizeBytes: 10_000_000,
            sizePerSecondBytes: 83_333,
            codec: "vp9",
            fps: 30,
        },
    ],
    audio: {
        formatId: 251,
        codec: "opus",
        bitrate: 80_000,
        sizeBytes: 500_000,
        bytesPerSecond: 500,
        itags: [],
    },
};

export const SAMPLE_YOUTUBE_LIVE: LiveMediaEstimate = {
    platform: "youtube",
    contentType: "live",
    title: "Live stream title",
    channelName: "Think Planes",
    formats: [
        {
            kind: "live",
            formatId: 303,
            resolution: 1080,
            sizePerSecondBytes: 1000,
            codec: "vp9",
            fps: 60,
        },
    ],
    audio: {
        formatId: 140,
        codec: "aac",
        bitrate: 8000,
        sizeBytes: 3_600_000,
        bytesPerSecond: 1000,
        itags: [],
    },
};

export const SAMPLE_TWITCH_VOD: VodMediaEstimate = {
    platform: "twitch",
    contentType: "vod",
    durationSeconds: 300,
    formats: [
        {
            kind: "vod",
            resolution: 1080,
            sizeBytes: 150_000_000,
            sizePerSecondBytes: 500_000,
        },
    ],
};

export const SAMPLE_TWITCH_LIVE: LiveMediaEstimate = {
    platform: "twitch",
    contentType: "live",
    channelName: "shroud",
    channelUrl: "https://www.twitch.tv/shroud",
    formats: [{ kind: "live", resolution: 1080, sizePerSecondBytes: 600_000 }],
};

export const SAMPLE_KICK_VOD: VodMediaEstimate = {
    platform: "kick",
    contentType: "vod",
    title: "xqc",
    channelName: "xqc",
    channelUrl: "https://kick.com/xqc",
    durationSeconds: 600,
    formats: [
        {
            kind: "vod",
            resolution: 1080,
            sizeBytes: 330_000_000,
            sizePerSecondBytes: 550_000,
        },
    ],
};

export const SAMPLE_KICK_LIVE: LiveMediaEstimate = {
    platform: "kick",
    contentType: "live",
    channelName: "xqc",
    channelUrl: "https://kick.com/xqc",
    formats: [{ kind: "live", resolution: 1080, sizePerSecondBytes: 650_000 }],
};
