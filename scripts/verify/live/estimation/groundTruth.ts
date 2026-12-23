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
