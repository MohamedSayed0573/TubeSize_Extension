import { stubFetch } from "../../fetchStub";

export const MASTER_M3U8 = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-STREAM-INF:BANDWIDTH=2602418,RESOLUTION=1280x720,CODECS="avc1.64001F,mp4a.40.2"
https://cdn.twitch.example/720p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1627418,RESOLUTION=852x480,CODECS="avc1.4D401F,mp4a.40.2"
https://cdn.twitch.example/480p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=974418,CODECS="avc1.4D401E,mp4a.40.2"
https://cdn.twitch.example/audio-only.m3u8
`;

/** Serves the page with a client ID, the given GQL `data`, and the master playlist for the rest. */
export function stubTwitchGql(data: Record<string, unknown>) {
    return stubFetch((input) => {
        const url = input.toString();
        if (url === "https://gql.twitch.tv/gql") return Response.json({ data });
        if (url.startsWith("https://www.twitch.tv/")) return new Response('clientId = "cid"');
        return new Response(MASTER_M3U8);
    });
}
