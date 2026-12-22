import { z } from "zod";

import { PROBE_TIMEOUT_MS } from "../shared";

function parseIsoDurationSeconds(raw: string | undefined): number | undefined {
    if (!raw) return undefined;
    const match =
        /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(
            raw.trim(),
        );
    if (!match) return undefined;
    const days = match[1] ? Number(match[1]) : 0;
    const hours = match[2] ? Number(match[2]) : 0;
    const mins = match[3] ? Number(match[3]) : 0;
    const secs = match[4] ? Number(match[4]) : 0;
    const total = days * 86_400 + hours * 3_600 + mins * 60 + secs;
    return Number.isFinite(total) && total > 0 ? total : undefined;
}

export function parseHlsMasterBandwidths(manifestText: string): Map<number, number> {
    const byResolution = new Map<number, number>();
    const lines = manifestText.split(/\r?\n/);
    for (const line of lines) {
        if (!line.startsWith("#EXT-X-STREAM-INF:")) continue;
        const avgBw = line.match(/\bAVERAGE-BANDWIDTH=(\d+)/i)?.[1];
        const bw = line.match(/(?:^|[:,])BANDWIDTH=(\d+)/i)?.[1];
        const bandwidth = Number(avgBw ?? bw);
        const resHeight = Number(line.match(/\bRESOLUTION=\d+x(\d+)/i)?.[1] ?? 0);
        if (!Number.isFinite(bandwidth) || bandwidth <= 0 || resHeight <= 0) continue;
        const existing = byResolution.get(resHeight) ?? 0;
        if (bandwidth > existing) byResolution.set(resHeight, bandwidth);
    }
    return byResolution;
}

function parseXmlAttr(tag: string, name: string): string | undefined {
    const match = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i").exec(tag);
    return match?.[1];
}

export function parseDashManifestGroundTruth(xml: string): {
    durationSeconds?: number;
    videoBandwidthByRes: Map<number, number>;
    maxAudioBandwidth: number;
} {
    const mpdOpen = xml.match(/<MPD\b[^>]*>/i)?.[0];
    const durationSeconds = parseIsoDurationSeconds(
        mpdOpen ? parseXmlAttr(mpdOpen, "mediaPresentationDuration") : undefined,
    );

    const videoBandwidthByRes = new Map<number, number>();
    let maxAudioBandwidth = 0;

    const adaptationRe = /<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/gi;
    for (const setMatch of xml.matchAll(adaptationRe)) {
        const setAttrs = setMatch[1] ?? "";
        const setBody = setMatch[2] ?? "";
        const setContentType = parseXmlAttr(setAttrs, "contentType")?.toLowerCase();
        const setMimeType = parseXmlAttr(setAttrs, "mimeType")?.toLowerCase();
        const setHeight = Number(parseXmlAttr(setAttrs, "height") ?? 0);

        const repRe = /<Representation\b([^>]*)\/?>/gi;
        for (const repMatch of setBody.matchAll(repRe)) {
            const repAttrs = repMatch[1] ?? "";
            const bandwidth = Number(parseXmlAttr(repAttrs, "bandwidth") ?? 0);
            if (!Number.isFinite(bandwidth) || bandwidth <= 0) continue;

            const repMime = parseXmlAttr(repAttrs, "mimeType")?.toLowerCase() ?? setMimeType;
            const height = Number(parseXmlAttr(repAttrs, "height") ?? setHeight);
            const isAudio = setContentType === "audio" || repMime?.startsWith("audio/");

            if (isAudio) {
                if (bandwidth > maxAudioBandwidth) maxAudioBandwidth = bandwidth;
                continue;
            }
            if (height > 0) {
                const existing = videoBandwidthByRes.get(height) ?? 0;
                if (bandwidth > existing) videoBandwidthByRes.set(height, bandwidth);
            }
        }
    }

    return { durationSeconds, videoBandwidthByRes, maxAudioBandwidth };
}

const TWITCH_GQL_URL = "https://gql.twitch.tv/gql";
const TWITCH_PUBLIC_CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";
const TWITCH_ACCESS_TOKEN_HASH = "0828119ded1c13477966434e15800ff57ddacf13ba1911c129dc2200705b0712";

/** A live channel whose master playlist was fetched independently of the extension. */
export interface LiveHlsGroundTruth {
    channel: string;
    bandwidthByResolution: Map<number, number>;
}

async function fetchTwitchMasterManifest(channel: string): Promise<string | null> {
    const tokenRes = await fetch(TWITCH_GQL_URL, {
        method: "POST",
        headers: {
            "client-id": TWITCH_PUBLIC_CLIENT_ID,
            "content-type": "application/json",
        },
        body: JSON.stringify({
            operationName: "PlaybackAccessToken",
            variables: {
                isLive: true,
                login: channel,
                isVod: false,
                vodID: "",
                playerType: "embed",
            },
            extensions: {
                persistedQuery: {
                    version: 1,
                    sha256Hash: TWITCH_ACCESS_TOKEN_HASH,
                },
            },
        }),
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (!tokenRes.ok) return null;
    const tokenJson = (await tokenRes.json()) as {
        data?: {
            streamPlaybackAccessToken?: { value?: string; signature?: string };
        };
    };
    const token = tokenJson.data?.streamPlaybackAccessToken;
    if (!token?.value || !token.signature) return null;

    const usherUrl = new URL(
        `https://usher.ttvnw.net/api/channel/hls/${encodeURIComponent(channel)}.m3u8`,
    );
    usherUrl.searchParams.set("sig", token.signature);
    usherUrl.searchParams.set("token", token.value);
    usherUrl.searchParams.set("allow_source", "true");
    usherUrl.searchParams.set("allow_audio_only", "true");

    const m3u8Res = await fetch(usherUrl, {
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (!m3u8Res.ok) return null;
    return await m3u8Res.text();
}

let twitchDiscovery: Promise<LiveHlsGroundTruth | null> | undefined;

/** One discovery per run, so every Twitch check targets the same channel. */
export function discoverLiveTwitchGroundTruth(): Promise<LiveHlsGroundTruth | null> {
    twitchDiscovery ??= findLiveTwitchGroundTruth();
    return twitchDiscovery;
}

async function findLiveTwitchGroundTruth(): Promise<LiveHlsGroundTruth | null> {
    const res = await fetch(TWITCH_GQL_URL, {
        method: "POST",
        headers: {
            "client-id": TWITCH_PUBLIC_CLIENT_ID,
            "content-type": "application/json",
        },
        body: JSON.stringify({
            query: "{ streams(first: 10) { edges { node { broadcaster { login } } } } }",
        }),
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
        data?: {
            streams?: {
                edges?: Array<{ node?: { broadcaster?: { login?: string } } }>;
            };
        };
    };
    const logins = (json.data?.streams?.edges ?? [])
        .map((edge) => edge.node?.broadcaster?.login?.trim().toLowerCase())
        .filter((login): login is string => Boolean(login && /^[a-z0-9_]+$/.test(login)));

    for (const channel of logins) {
        const manifest = await fetchTwitchMasterManifest(channel).catch(() => null);
        if (!manifest) continue;
        const bandwidthByResolution = parseHlsMasterBandwidths(manifest);
        if (bandwidthByResolution.size >= 2) {
            return { channel, bandwidthByResolution };
        }
    }
    return null;
}

const KICK_LIVESTREAMS_URL =
    "https://web.kick.com/api/v1/livestreams?limit=10&sort=viewer_count_desc";

const kickLivestreamsSchema = z.object({
    data: z.object({
        livestreams: z.array(z.object({ channel: z.object({ slug: z.string() }) })),
    }),
});

const kickChannelSchema = z.object({ playback_url: z.string().nullish() });

async function fetchKickJson<T>(url: string, schema: z.ZodType<T>): Promise<T | null> {
    const res = await fetch(url, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const parsed = schema.safeParse(await res.json());
    return parsed.success ? parsed.data : null;
}

/**
 * Picks a popular live Kick channel and reads its master playlist through the
 * public channel API, a different path from the extension's page scrape plus
 * `web.kick.com/api/v1/stream/{id}/playback`.
 */
export async function discoverLiveKickGroundTruth(): Promise<LiveHlsGroundTruth | null> {
    const listing = await fetchKickJson(KICK_LIVESTREAMS_URL, kickLivestreamsSchema);
    const slugs = (listing?.data.livestreams ?? [])
        .map((stream) => stream.channel.slug.trim().toLowerCase())
        .filter((slug) => /^[a-z0-9_-]+$/.test(slug));

    for (const channel of slugs) {
        const bandwidthByResolution = await fetchKickChannelBandwidths(channel).catch(() => null);
        if (bandwidthByResolution && bandwidthByResolution.size >= 2) {
            return { channel, bandwidthByResolution };
        }
    }
    return null;
}

async function fetchKickChannelBandwidths(channel: string): Promise<Map<number, number> | null> {
    const info = await fetchKickJson(
        `https://kick.com/api/v2/channels/${encodeURIComponent(channel)}`,
        kickChannelSchema,
    );
    if (!info?.playback_url) return null;
    const res = await fetch(info.playback_url, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return res.ok ? parseHlsMasterBandwidths(await res.text()) : null;
}

const youtubePlayerResponseSchema = z.object({
    playabilityStatus: z.object({ status: z.string() }).optional(),
    videoDetails: z
        .object({
            videoId: z.string(),
            isLive: z.boolean().optional(),
            lengthSeconds: z.coerce.number().optional(),
        })
        .optional(),
    streamingData: z
        .object({
            adaptiveFormats: z
                .array(
                    z.object({
                        itag: z.number(),
                        mimeType: z.string().optional(),
                        qualityLabel: z.string().optional(),
                        height: z.number().optional(),
                        contentLength: z.coerce.number().optional(),
                        bitrate: z.number().optional(),
                    }),
                )
                .default([]),
        })
        .optional(),
});

/**
 * Sizes YouTube's own watch page reports. VOD values are total bytes from
 * `contentLength`; live values are bytes per hour from `bitrate`, matching the
 * unit the popup shows for each content type.
 */
export interface YoutubePlayerGroundTruth {
    videoId: string;
    isLive: boolean;
    playabilityStatus: string;
    durationSeconds?: number;
    videoBytesByHeight: Map<number, number[]>;
    audioBytes: number[];
}

export function parseYoutubePlayerGroundTruth(raw: unknown): YoutubePlayerGroundTruth | null {
    const parsed = youtubePlayerResponseSchema.safeParse(raw);
    if (!parsed.success || !parsed.data.videoDetails) return null;
    const { playabilityStatus, videoDetails, streamingData } = parsed.data;
    const isLive = videoDetails.isLive ?? false;

    const videoBytesByHeight = new Map<number, number[]>();
    const audioBytes: number[] = [];
    for (const format of streamingData?.adaptiveFormats ?? []) {
        const bytes = isLive ? ((format.bitrate ?? 0) * 3600) / 8 : (format.contentLength ?? 0);
        if (!(bytes > 0)) continue;
        if (format.mimeType?.startsWith("audio/")) {
            audioBytes.push(bytes);
            continue;
        }
        if (!format.mimeType?.startsWith("video/")) continue;
        // Nominal resolution: YouTube's own qualityLabel, not the pixel height.
        const labelHeight = Number.parseInt(format.qualityLabel ?? "", 10);
        const height = Number.isNaN(labelHeight) ? (format.height ?? 0) : labelHeight;
        if (height <= 0) continue;
        videoBytesByHeight.set(height, [...(videoBytesByHeight.get(height) ?? []), bytes]);
    }

    return {
        videoId: videoDetails.videoId,
        isLive,
        playabilityStatus: playabilityStatus?.status ?? "UNKNOWN",
        ...(videoDetails.lengthSeconds ? { durationSeconds: videoDetails.lengthSeconds } : {}),
        videoBytesByHeight,
        audioBytes,
    };
}

/**
 * Resolves a channel's `/live` page to the watch URL of its current broadcast,
 * so the canary never pins a live video ID that rots when the stream restarts.
 */
export async function resolveYoutubeChannelLiveUrl(channelLiveUrl: string): Promise<string | null> {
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
