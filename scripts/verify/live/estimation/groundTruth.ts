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

export interface TwitchLiveGroundTruth {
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

export async function discoverLiveTwitchGroundTruth(): Promise<TwitchLiveGroundTruth | null> {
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
        const manifest = await fetchTwitchMasterManifest(channel);
        if (!manifest) continue;
        const bandwidthByResolution = parseHlsMasterBandwidths(manifest);
        if (bandwidthByResolution.size >= 2) {
            return { channel, bandwidthByResolution };
        }
    }
    return null;
}
