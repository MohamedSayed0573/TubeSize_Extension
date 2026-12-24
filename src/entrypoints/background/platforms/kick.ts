import type {
    LiveMediaEstimate,
    MediaEstimate,
    VodMediaEstimate,
} from "@app-types/platforms.types";
import type { MediaEstimateError } from "@shared/domain/mediaEstimateError";
import {
    getPlatformDisplayName,
    isKickVideoUuid,
    type ParsedKickMedia,
} from "@shared/domain/platformUrl";
import { getMediaCache, saveMediaCache } from "@shared/extension/mediaCache";
import type { PageHtmlFetcher } from "@shared/utils/utils";
import * as cheerio from "cheerio";
import { Effect } from "effect";
import { parse, toSeconds } from "iso8601-duration";
import { z } from "zod";

import type { VideoMetadataInput } from "@/db";
import {
    attempt,
    attemptPromise,
    failWith,
    fetchJson,
    fetchText,
    resolveHlsStreams,
    toVodFormats,
} from "@/entrypoints/background/media";

const kickPlaybackResponseSchema = z.object({
    playback_url: z
        .object({
            live: z.string().optional(),
        })
        .optional(),
});

// The VOD page's JSON-LD VideoObject is the only place Kick still exposes a
// VOD's master playlist: /api/v1/video/{uuid} returns 404, and the channel
// videos API leaves `source` empty for finished VODs.
const kickVodVideoObjectSchema = z.object({
    "@type": z.literal("VideoObject"),
    contentUrl: z.url(),
    duration: z.iso
        .duration()
        .transform((value) => Math.round(toSeconds(parse(value))))
        .pipe(z.number().positive()),
    name: z.string().nullish(),
});

const jsonLdGraphSchema = z.object({ "@graph": z.array(z.unknown()) });

function getKickHtml(url: string): Effect.Effect<string, MediaEstimateError> {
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

const getKickLiveMasterM3u8Url = Effect.fnUntraced(function* (
    streamId: string,
): Effect.fn.Return<string, MediaEstimateError> {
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

    const parsedPlayback = yield* fetchJson(url, kickPlaybackResponseSchema, {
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
        return yield* failWith("stream_offline", "Master M3U8 URL not found in playback response");
    }

    return m3u8Url;
});

const estimateKickLive = Effect.fnUntraced(function* (
    channelName: string,
    isFromPopup?: boolean,
): Effect.fn.Return<LiveMediaEstimate, MediaEstimateError> {
    const html = yield* getKickHtml(`https://kick.com/${channelName}`);
    const streamId = getKickStreamId(html);
    if (!streamId) {
        return yield* failWith("stream_offline", "Failed to extract stream ID from the page");
    }

    const masterM3u8Url = yield* getKickLiveMasterM3u8Url(streamId);
    const formats = yield* resolveHlsStreams(masterM3u8Url, {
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
});

type KickVodVideoObject = z.infer<typeof kickVodVideoObjectSchema>;

function findKickVodVideoObject(html: string): KickVodVideoObject | undefined {
    const $ = cheerio.load(html);
    for (const script of $('script[type="application/ld+json"]').toArray()) {
        let data: unknown;
        try {
            data = JSON.parse($(script).text());
        } catch {
            continue;
        }
        const graph = jsonLdGraphSchema.safeParse(data);
        for (const node of graph.success ? graph.data["@graph"] : [data]) {
            const video = kickVodVideoObjectSchema.safeParse(node);
            if (video.success) return video.data;
        }
    }
    return undefined;
}

const estimateKickVod = Effect.fnUntraced(function* (
    mediaId: string,
    channelName?: string,
): Effect.fn.Return<VodMediaEstimate, MediaEstimateError> {
    const cached = yield* attemptPromise(() => getMediaCache("kick", mediaId));
    if (cached?.contentType === "vod") {
        return cached;
    }

    // Kick serves VOD pages only under the channel path; /video/{uuid} is a 404.
    if (!channelName) {
        return yield* failWith(
            "unsupported_url",
            "Kick VOD links without a channel name can't be resolved",
        );
    }

    // Kick only serves VOD pages by UUID; older title-slug links are a 404.
    if (!isKickVideoUuid(mediaId)) {
        return yield* failWith("unavailable", "Kick VOD ID is not a UUID");
    }

    const html = yield* getKickHtml(`https://kick.com/${channelName}/videos/${mediaId}`);
    const video = yield* attempt(() => findKickVodVideoObject(html));
    if (!video) {
        return yield* failWith(
            "unavailable",
            "Kick VOD playlist or duration not found on the VOD page",
        );
    }

    const durationSeconds = video.duration;
    const streams = yield* resolveHlsStreams(video.contentUrl);
    const estimate: VodMediaEstimate = {
        platform: "kick",
        contentType: "vod",
        title: video.name?.trim() || channelName,
        channelName,
        channelUrl: `https://kick.com/${channelName}`,
        durationSeconds,
        formats: toVodFormats(streams, durationSeconds),
    };
    yield* attemptPromise(() => saveMediaCache("kick", mediaId, estimate));

    return estimate;
});

export function estimateKick(
    media: ParsedKickMedia,
    context: { isFromPopup?: boolean } = {},
): Effect.Effect<MediaEstimate, MediaEstimateError> {
    return media.contentType === "vod"
        ? estimateKickVod(media.mediaId, media.channelName)
        : estimateKickLive(media.channelName, context.isFromPopup);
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
): Promise<VideoMetadataInput> {
    const channelName = media.channelName || undefined;
    const pageMeta = await fetchKickPageMeta(url, fetchHtml);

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
