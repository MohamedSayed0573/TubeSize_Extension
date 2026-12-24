import { PROBE_TIMEOUT_MS } from "../helpers/compare";
import { defineYoutubePopupCheck } from "../helpers/youtubePopupCheck";
import { InconclusiveError } from "../types";

const YOUTUBE_24_7_LIVE_CHANNELS = [
    "https://www.youtube.com/@LofiGirl/live",
    "https://www.youtube.com/@SkyNews/live",
] as const;

/**
 * Resolves a channel's `/live` page to the watch URL of its current broadcast,
 * so the check never pins a live video ID that rots when the stream restarts.
 */
async function resolveYoutubeChannelLiveUrl(channelLiveUrl: string): Promise<string | null> {
    const res = await fetch(channelLiveUrl, {
        headers: { "accept-language": "en-US,en;q=0.9" },
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    return parseYoutubeCanonicalWatchUrl(await res.text());
}

export function parseYoutubeCanonicalWatchUrl(html: string): string | null {
    const href = /<link rel="canonical" href="([^"]+)"/.exec(html)?.[1];
    const videoId = href
        ? /^https:\/\/www\.youtube\.com\/watch\?v=([\w-]{11})$/.exec(href)?.[1]
        : undefined;
    return videoId ? `https://www.youtube.com/watch?v=${videoId}` : null;
}

export const youtubeLive = defineYoutubePopupCheck({
    name: "youtube-live",
    kind: "platform-live",
    isLive: true,
    async url() {
        for (const channelLiveUrl of YOUTUBE_24_7_LIVE_CHANNELS) {
            const watchUrl = await resolveYoutubeChannelLiveUrl(channelLiveUrl).catch(() => null);
            if (watchUrl) return watchUrl;
        }
        throw new InconclusiveError(
            `Could not resolve a current broadcast (channels offline, or YouTube blocked this IP): ${YOUTUBE_24_7_LIVE_CHANNELS.join(", ")}`,
        );
    },
});
