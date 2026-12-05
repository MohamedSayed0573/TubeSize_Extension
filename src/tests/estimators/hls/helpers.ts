export const MASTER_URL = "https://cdn.example.com/master.m3u8";

export function buildMasterM3u8(
    variants: Array<{ height?: number; bandwidth: number; uri: string }>,
) {
    const lines = ["#EXTM3U", "#EXT-X-VERSION:3"];
    for (const variant of variants) {
        const attrs = [`BANDWIDTH=${variant.bandwidth}`];
        if (variant.height !== undefined) {
            const width = Math.round((variant.height * 16) / 9);
            attrs.push(`RESOLUTION=${width}x${variant.height}`);
        }
        lines.push(`#EXT-X-STREAM-INF:${attrs.join(",")}`, variant.uri);
    }
    return lines.join("\n");
}

export function buildMediaPlaylist(
    segments: Array<{ duration: number; title: string; uri: string }>,
) {
    const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:2"];
    for (const segment of segments) {
        lines.push(`#EXTINF:${segment.duration},${segment.title}`, segment.uri);
    }
    return lines.join("\n");
}

export function liveSegments(prefix: string, count: number, duration = 2) {
    return Array.from({ length: count }, (_, index) => ({
        duration,
        title: "live",
        uri: `https://cdn.example.com/${prefix}/seg-${index}.ts`,
    }));
}
