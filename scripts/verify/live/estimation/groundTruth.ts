import { PROBE_TIMEOUT_MS } from "../shared";

interface YoutubeAdaptiveFormat {
    mimeType?: string;
    height?: number;
    qualityLabel?: string;
    contentLength?: string;
    bitrate?: number;
    approxDurationMs?: string;
}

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

function extractBalancedJsonObject(source: string, marker: string): string | undefined {
    const markerIdx = source.indexOf(marker);
    if (markerIdx === -1) return undefined;
    const start = source.indexOf("{", markerIdx + marker.length);
    if (start === -1) return undefined;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < source.length; i++) {
        const ch = source[i];
        if (inString) {
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') inString = true;
        else if (ch === "{") depth++;
        else if (ch === "}") {
            depth--;
            if (depth === 0) return source.slice(start, i + 1);
        }
    }
    return undefined;
}

export async function fetchYoutubeGroundTruth(videoId: string): Promise<{
    durationSeconds: number;
    rangeByResolution: Map<number, { minBytes: number; maxBytes: number }>;
} | null> {
    const res = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
        headers: { "accept-language": "en-US,en;q=0.9" },
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const html = await res.text();
    const rawJson = extractBalancedJsonObject(html, "ytInitialPlayerResponse =");
    if (!rawJson) return null;

    const parsed = JSON.parse(rawJson) as {
        videoDetails?: { lengthSeconds?: string };
        streamingData?: { adaptiveFormats?: YoutubeAdaptiveFormat[] };
    };
    const durationSeconds = Number(parsed.videoDetails?.lengthSeconds ?? 0);
    const adaptive = parsed.streamingData?.adaptiveFormats ?? [];
    if (!(durationSeconds > 0) || adaptive.length === 0) return null;

    const formatBytes = (fmt: YoutubeAdaptiveFormat): number | undefined => {
        const cl = Number(fmt.contentLength);
        if (Number.isFinite(cl) && cl > 0) return cl;
        const durSec = Number(fmt.approxDurationMs) / 1000 || durationSeconds;
        if (fmt.bitrate && fmt.bitrate > 0 && durSec > 0) {
            return (fmt.bitrate / 8) * durSec;
        }
        return undefined;
    };

    const audioSizes: number[] = [];
    const videoByRes = new Map<number, number[]>();

    for (const fmt of adaptive) {
        const bytes = formatBytes(fmt);
        if (bytes === undefined) continue;
        if (fmt.mimeType?.startsWith("audio/")) {
            audioSizes.push(bytes);
            continue;
        }
        if (fmt.mimeType?.startsWith("video/")) {
            const labelHeight = Number(fmt.qualityLabel?.match(/^(\d{3,4})p/i)?.[1] ?? 0);
            const resHeight = labelHeight > 0 ? labelHeight : (fmt.height ?? 0);
            if (!(resHeight > 0)) continue;
            const list = videoByRes.get(resHeight) ?? [];
            list.push(bytes);
            videoByRes.set(resHeight, list);
        }
    }

    const minAudio = audioSizes.length > 0 ? Math.min(...audioSizes) : 0;
    const maxAudio = audioSizes.length > 0 ? Math.max(...audioSizes) : 0;
    const rangeByResolution = new Map<number, { minBytes: number; maxBytes: number }>();
    for (const [resHeight, sizes] of videoByRes) {
        rangeByResolution.set(resHeight, {
            minBytes: Math.min(...sizes) + minAudio,
            maxBytes: Math.max(...sizes) + maxAudio,
        });
    }

    return { durationSeconds, rangeByResolution };
}
