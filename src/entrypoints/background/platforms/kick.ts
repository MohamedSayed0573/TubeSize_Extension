import type {
    LiveMediaEstimate,
    MediaEstimate,
    VodMediaEstimate,
} from "@app-types/platforms.types";
import { MediaEstimateError } from "@shared/domain/mediaEstimateError";
import {
    getPlatformDisplayName,
    isKickVideoUuid,
    type ParsedKickMedia,
} from "@shared/domain/platformUrl";
import { getMediaCache, saveMediaCache } from "@shared/extension/mediaCache";
import type { PageHtmlFetcher } from "@shared/utils/utils";
import * as cheerio from "cheerio";
import { z } from "zod";

import type { VideoMetadataInput } from "@/db";
import { resolveHlsStreams, toVodFormats } from "@/entrypoints/background/media";
import { fetchJson, fetchText } from "@/entrypoints/background/media";

const kickPlaybackResponseSchema = z.object({
    playback_url: z
        .object({
            live: z.string().optional(),
        })
        .optional(),
});

// kick.com/api/v2/channels/{slug}/videos — duration is in milliseconds
const kickChannelVideosResponseSchema = z.array(
    z.object({
        slug: z.string(),
        source: z.string().nullable(),
        duration: z.number(),
        session_title: z.string().nullish(),
    }),
);

// kick.com/api/v1/video/{uuid} — livestream duration is in milliseconds
const kickVideoResponseSchema = z.object({
    source: z.string().nullable(),
    livestream: z
        .object({
            duration: z.number(),
        })
        .nullable(),
    title: z.string().nullish(),
});

async function getKickHtml(url: string): Promise<string> {
    return fetchText(url, {
        init: {
            method: "GET",
            credentials: "include",
        },
        fetchErrorPrefix: "Error fetching Kick page HTML",
        readErrorPrefix: "Error reading Kick page HTML",
    });
}

function getKickStreamId(html: string): string | undefined {
    const match = html.match(/vod_id\\":\\"([^\\]+)/) || html.match(/vod_id":"([^"]+)"}/);
    if (!match?.[1]) return;
    return match[1];
}

async function getKickLiveMasterM3u8Url(streamId: string): Promise<string> {
    const url = `https://web.kick.com/api/v1/stream/${streamId}/playback`;
    const payload = {
        video_player: {
            player: {
                player_name: "web",
                player_version: "web_0e2dbb8c",
                player_software: "IVS Player",
                player_software_version: "1.49.0",
            },
            mux_sdk: { sdk_available: false },
            datazoom_sdk: { sdk_available: false },
            google_ads_sdk: { sdk_available: false },
        },
        video_session: {
            page_type: "channel",
            player_remote_played: false,
            viewer_connection_type: "",
            enable_sampling: false,
        },
        user_session: {
            player_device_id: "",
            player_resettable_id: "",
            player_resettable_consent_type: "",
        },
    };

    const parsedPlayback = await fetchJson(url, kickPlaybackResponseSchema, {
        init: {
            method: "POST",
            body: JSON.stringify(payload),
            credentials: "include",
            headers: {
                accept: "application/json",
                "content-type": "application/json",
                "x-app-platform": "web",
            },
        },
        fetchErrorPrefix: "Error fetching playback info",
        readErrorPrefix: "Error reading Kick playback info",
        notFoundCode: "stream_offline",
    });
    const m3u8Url = parsedPlayback.playback_url?.live;
    if (!m3u8Url) {
        throw new MediaEstimateError(
            "stream_offline",
            "Master M3U8 URL not found in playback response",
        );
    }

    return m3u8Url;
}

async function estimateKickLive(
    channelName: string,
    isFromPopup: boolean,
): Promise<LiveMediaEstimate> {
    const html = await getKickHtml(`https://kick.com/${channelName}`);
    const streamId = getKickStreamId(html);
    if (!streamId) {
        throw new MediaEstimateError("stream_offline", "Failed to extract stream ID from the page");
    }

    const masterM3u8Url = await getKickLiveMasterM3u8Url(streamId);
    const formats = await resolveHlsStreams(masterM3u8Url, {
        sampleSegments: isFromPopup,
        notFoundCode: "stream_offline",
    });

    return {
        platform: "kick",
        contentType: "live",
        formats,
        channelName,
        channelUrl: `https://kick.com/${channelName}`,
    };
}

// Kick VOD URLs use one of two ID formats: newer ones use a title slug
// (c7093a5c-some-title) while older ones use the video UUID. UUID videos can
// be fetched directly from the video API, which works for VODs of any age.

type ResolvedKickVod = {
    source: string;
    durationMs: number;
    title?: string;
};

async function getKickVodByUuid(mediaId: string): Promise<ResolvedKickVod> {
    const video = await fetchJson(
        `https://kick.com/api/v1/video/${mediaId}`,
        kickVideoResponseSchema,
        {
            init: { credentials: "include" },
            fetchErrorPrefix: "Error fetching Kick video",
            readErrorPrefix: "Error reading Kick video",
        },
    );
    if (!video.source) {
        throw new MediaEstimateError("unavailable", "Kick VOD source not found");
    }
    if (video.livestream == null) {
        throw new MediaEstimateError("unavailable", "Kick VOD duration not found");
    }
    const title = video.title?.trim();
    return {
        source: video.source,
        durationMs: video.livestream.duration,
        ...(title ? { title } : {}),
    };
}

// The videos API lists each VOD with its source master.m3u8 and duration (ms),
// so slug-based VODs don't need the HTML page. Note: this endpoint ignores
// pagination parameters (offset/limit/cursor) and returns the channel's full
// public VOD list, so only VODs present in that list can be resolved this way.
async function findKickVodInChannelVideos(
    channelName: string,
    mediaId: string,
): Promise<ResolvedKickVod> {
    const videos = await fetchJson(
        `https://kick.com/api/v2/channels/${channelName}/videos`,
        kickChannelVideosResponseSchema,
        {
            init: { credentials: "include" },
            fetchErrorPrefix: "Error fetching Kick channel videos",
            readErrorPrefix: "Error reading Kick channel videos",
        },
    );
    const video = videos.find((entry) => entry.slug === mediaId);
    if (!video?.source) {
        throw new MediaEstimateError("unavailable", "Kick VOD not found in channel videos");
    }
    const title = video.session_title?.trim();
    return {
        source: video.source,
        durationMs: video.duration,
        ...(title ? { title } : {}),
    };
}

async function estimateKickVod(
    mediaId: string,
    rawChannelName?: string,
): Promise<VodMediaEstimate> {
    const cached = await getMediaCache("kick", mediaId);
    if (cached?.contentType === "vod") {
        return cached;
    }

    const channelName = rawChannelName || undefined;
    let vod: ResolvedKickVod;
    if (isKickVideoUuid(mediaId)) {
        vod = await getKickVodByUuid(mediaId);
    } else if (channelName) {
        vod = await findKickVodInChannelVideos(channelName, mediaId);
    } else {
        throw new MediaEstimateError(
            "unsupported_url",
            "Kick channel name is required for slug VODs",
        );
    }

    const { source, durationMs } = vod;
    if (!Number.isFinite(durationMs) || durationMs <= 0) {
        throw new MediaEstimateError("unavailable", "Kick VOD duration not found");
    }

    const durationSeconds = Math.round(durationMs / 1000);
    const streams = await resolveHlsStreams(source);
    const title = vod.title ?? channelName;

    const estimate: VodMediaEstimate = {
        platform: "kick",
        contentType: "vod",
        ...(title ? { title } : {}),
        ...(channelName
            ? {
                  channelName,
                  channelUrl: `https://kick.com/${channelName}`,
              }
            : {}),
        durationSeconds,
        formats: toVodFormats(streams, durationSeconds),
    };
    await saveMediaCache("kick", mediaId, estimate);

    return estimate;
}

export function estimateKick(
    media: ParsedKickMedia,
    context: { isFromPopup?: boolean } = {},
): Promise<MediaEstimate> {
    return media.contentType === "vod"
        ? estimateKickVod(media.mediaId, media.channelName)
        : estimateKickLive(media.channelName, context.isFromPopup ?? true);
}

async function fetchKickPageMeta(
    url: string,
    fetchHtml: PageHtmlFetcher,
): Promise<{ title: string; thumbnailUrl: string } | undefined> {
    try {
        const html = await fetchHtml(url);
        if (!html) return undefined;

        const $ = cheerio.load(html);
        return {
            title:
                $('meta[property="og:title"]').attr("content")?.trim() || $("title").text().trim(),
            thumbnailUrl: $('meta[property="og:image"]').attr("content")?.trim() ?? "",
        };
    } catch {
        return undefined;
    }
}

export async function fetchKickMetadata(
    media: ParsedKickMedia,
    url: string,
    fetchHtml: PageHtmlFetcher,
    options?: { requirePageMetadata?: boolean },
): Promise<VideoMetadataInput | undefined> {
    const channelName = media.channelName || undefined;
    const pageMeta = await fetchKickPageMeta(url, fetchHtml);

    // Refreshing an existing record must not clobber a real title/thumbnail with
    // channel fallbacks when the page is offline or returns a 404.
    if (options?.requirePageMetadata && !pageMeta?.title) return undefined;

    return {
        type: "kick",
        contentType: media.contentType,
        mediaId: media.mediaId,
        url,
        title: pageMeta?.title || channelName || getPlatformDisplayName("kick"),
        channelName: channelName ?? "",
        channelUrl: channelName ? `https://kick.com/${channelName}` : "",
        thumbnailUrl: pageMeta?.thumbnailUrl ?? "",
    };
}
