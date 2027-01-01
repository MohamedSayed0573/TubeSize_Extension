import type { Origin, VideoKey } from "@app-types/types";
import { toVideoKey } from "@shared/domain/platformUrl";
import { getDateKey, getLastNDays } from "@shared/utils/dateUtils";

import type { SiteUsage, UsageRecords, VideoMetadata, WatchHistory } from "@/db";

const MB = 1_000_000;

function createRandomInt() {
    let state = 0x54756265;
    return (min: number, max: number) => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * (max - min + 1)) + min;
    };
}

export function buildSampleUsage(dayCount: number): UsageRecords {
    const youtubeVideos = [
        {
            videoKey: toVideoKey("youtube", "rfscVS0vtbw"),
            title: "Learn Python - Full Course for Beginners",
            channelName: "freeCodeCamp.org",
            channelUrl: "https://www.youtube.com/@freecodecamp",
        },
        {
            videoKey: toVideoKey("youtube", "w7ejDZ8SWv8"),
            title: "React in 100 Seconds",
            channelName: "Fireship",
            channelUrl: "https://www.youtube.com/@Fireship",
        },
        {
            videoKey: toVideoKey("youtube", "wKBu_dEaF9E"),
            title: "تعلم البرمجة من الصفر | الدرس الأول",
            channelName: "Elzero Web School",
            channelUrl: "https://www.youtube.com/@ElzeroWebSchool",
        },
    ];

    const videoMetadata: VideoMetadata[] = [
        ...youtubeVideos.map((video) => ({ ...video, type: "youtube" as const, thumbnailUrl: "" })),
        {
            videoKey: toVideoKey("twitch", "1234567890"),
            type: "twitch",
            title: "Ranked grind to Radiant — full VOD",
            channelName: "shroud",
            channelUrl: "https://www.twitch.tv/shroud",
            thumbnailUrl: "",
            contentType: "vod",
            url: "https://www.twitch.tv/videos/1234567890",
        },
        {
            videoKey: toVideoKey("twitch", "shroud"),
            type: "twitch",
            title: "shroud — Live",
            channelName: "shroud",
            channelUrl: "https://www.twitch.tv/shroud",
            thumbnailUrl: "",
            contentType: "live",
            url: "https://www.twitch.tv/shroud",
        },
        {
            videoKey: toVideoKey("kick", "kick-vod-98231"),
            type: "kick",
            title: "GTA RP — full session",
            channelName: "xqc",
            channelUrl: "https://kick.com/xqc",
            thumbnailUrl: "",
            contentType: "vod",
            url: "https://kick.com/xqc/videos/kick-vod-98231",
        },
    ];

    const randomInt = createRandomInt();
    const siteUsage: SiteUsage[] = [];
    const watchHistory: WatchHistory[] = [];

    for (const [daysAgo, day] of [...getLastNDays(dayCount, getDateKey()).entries()].toReversed()) {
        const youtube = randomInt(250 * MB, 1400 * MB);
        const twitch = randomInt(120 * MB, 650 * MB);
        const kick = randomInt(60 * MB, 300 * MB);
        const github = randomInt(15 * MB, 90 * MB);
        const drive = randomInt(10 * MB, 45 * MB);
        const gmail = randomInt(5 * MB, 20 * MB);
        siteUsage.push({
            day,
            usage: {
                "https://www.youtube.com": youtube,
                "https://m.youtube.com": Math.round(youtube * 0.08),
                "https://www.twitch.tv": twitch,
                "https://www.kick.com": kick,
                "https://github.com": github,
                "https://drive.google.com": drive,
                "https://mail.google.com": gmail,
            } as Record<Origin, number>,
            uploads: {
                "https://www.youtube.com": Math.round(youtube * 0.01),
                "https://www.twitch.tv": Math.round(twitch * 0.01),
                "https://github.com": Math.round(github * 0.1),
                "https://drive.google.com": Math.round(drive * 0.8),
                "https://mail.google.com": Math.round(gmail * 0.3),
            } as Record<Origin, number>,
        });
        watchHistory.push({
            day,
            videos: {
                [youtubeVideos[daysAgo % youtubeVideos.length]!.videoKey]: Math.round(
                    youtube * 0.8,
                ),
                [daysAgo % 2 === 0 ? "twitch:1234567890" : "twitch:shroud"]: Math.round(
                    twitch * 0.8,
                ),
                "kick:kick-vod-98231": Math.round(kick * 0.8),
            } as Record<VideoKey, number>,
        });
    }

    return { siteUsage, watchHistory, videoMetadata };
}
