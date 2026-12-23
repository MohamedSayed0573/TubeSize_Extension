import { describe, expect, test } from "bun:test";

import type { ParsedTwitchMedia } from "@shared/domain/platformUrl";

import { fetchTwitchMetadata } from "@/entrypoints/background/platforms/twitch";

function twitchPageHtml(ldJson: string, metaDescription?: string) {
    return `<!doctype html>
<html>
    <head>
        ${metaDescription ? `<meta name="description" content="${metaDescription}" />` : ""}
        <script type="application/ld+json">${ldJson}</script>
    </head>
    <body></body>
</html>`;
}

describe("fetchTwitchMetadata", () => {
    const vodMedia: ParsedTwitchMedia = {
        kind: "media",
        platform: "twitch",
        contentType: "vod",
        mediaId: "2748008198",
    };
    const vodUrl = "https://www.twitch.tv/videos/2748008198";
    const liveMedia: ParsedTwitchMedia = {
        kind: "media",
        platform: "twitch",
        contentType: "live",
        mediaId: "summit1g",
        channelName: "summit1g",
    };
    const liveUrl = "https://www.twitch.tv/summit1g";

    const vodGraph = JSON.stringify({
        "@graph": [
            {
                "@type": "VideoObject",
                name: "[612/730] 🔴 NEW CLASH ROYALE SEASON 🔴",
                description: "jynxzi went live on Twitch. Catch up on their Clash Royale VOD now.",
                thumbnailUrl: [
                    "https://vod-secure.twitch.tv/thumb-80x45.jpg",
                    "https://vod-secure.twitch.tv/thumb-640x360.jpg",
                ],
            },
        ],
    });

    const liveGraph = JSON.stringify({
        "@graph": [
            {
                "@type": "Person",
                alternateName: "summit1g",
                url: "https://www.twitch.tv/summit1g",
            },
            { "@type": "BreadcrumbList", itemListElement: [] },
            {
                "@type": "ItemList",
                itemListElement: [{ "@type": "VideoObject", name: "older vod" }],
            },
            {
                "@type": "VideoObject",
                name: "summit1g - Twitch",
                description: "chillin vanilla Extinction difficulty - !starforge",
                thumbnailUrl: [
                    "https://static-cdn.jtvnw.net/previews-ttv/live_user_summit1g-80x45.jpg",
                ],
            },
        ],
    });

    const offlineLiveGraph = JSON.stringify({
        "@graph": [
            { "@type": "Person", alternateName: "summit1g" },
            { "@type": "BreadcrumbList", itemListElement: [] },
            { "@type": "ItemList", itemListElement: [] },
        ],
    });

    test("should parse vod title and channel from the meta description", async () => {
        const html = twitchPageHtml(
            vodGraph,
            "jynxzi went live on Twitch. Catch up on their VOD now.",
        );
        const metadata = await fetchTwitchMetadata(vodMedia, vodUrl, async () => html);

        expect(metadata).toEqual({
            type: "twitch",
            contentType: "vod",
            mediaId: "2748008198",
            url: vodUrl,
            title: "[612/730] 🔴 NEW CLASH ROYALE SEASON 🔴",
            channelName: "jynxzi",
            channelUrl: "https://www.twitch.tv/jynxzi",
            thumbnailUrl: "https://vod-secure.twitch.tv/thumb-80x45.jpg",
        });
    });

    test("should parse the live title and preserve channelName while live", async () => {
        const metadata = await fetchTwitchMetadata(liveMedia, liveUrl, async () =>
            twitchPageHtml(liveGraph),
        );

        expect(metadata).toEqual({
            type: "twitch",
            contentType: "live",
            mediaId: "summit1g",
            url: liveUrl,
            title: "chillin vanilla Extinction difficulty - !starforge",
            channelName: "summit1g",
            channelUrl: "https://www.twitch.tv/summit1g",
            thumbnailUrl: "https://static-cdn.jtvnw.net/previews-ttv/live_user_summit1g-80x45.jpg",
        });
    });

    test("should leave channelName and channelUrl empty when no channel login is found", async () => {
        const graph = JSON.stringify({
            "@graph": [
                { "@type": "VideoObject", name: "Untitled broadcast", thumbnailUrl: "t.jpg" },
            ],
        });

        const metadata = await fetchTwitchMetadata(vodMedia, vodUrl, async () =>
            twitchPageHtml(graph),
        );
        expect(metadata).toMatchObject({ channelName: "", channelUrl: "" });
    });

    test("should accept a plain string thumbnailUrl", async () => {
        const graph = JSON.stringify({
            "@graph": [{ "@type": "VideoObject", name: "title", thumbnailUrl: "thumb.jpg" }],
        });

        const metadata = await fetchTwitchMetadata(vodMedia, vodUrl, async () =>
            twitchPageHtml(graph),
        );
        expect(metadata?.thumbnailUrl).toBe("thumb.jpg");
    });

    test("should return an empty thumbnail while the vod is still processing", async () => {
        const graph = JSON.stringify({
            "@graph": [
                {
                    "@type": "VideoObject",
                    name: "title",
                    thumbnailUrl: ["https://vod-secure.twitch.tv/_404/404_processing_640x360.png"],
                },
            ],
        });

        const metadata = await fetchTwitchMetadata(vodMedia, vodUrl, async () =>
            twitchPageHtml(graph),
        );
        expect(metadata?.thumbnailUrl).toBe("");
    });

    test("should fall back to an empty thumbnail when thumbnailUrl is missing", async () => {
        const graph = JSON.stringify({
            "@graph": [{ "@type": "VideoObject", name: "title" }],
        });

        const metadata = await fetchTwitchMetadata(vodMedia, vodUrl, async () =>
            twitchPageHtml(graph),
        );
        expect(metadata?.thumbnailUrl).toBe("");
    });

    test("should return undefined when HTML is missing, lacks ld+json, or lacks top-level VideoObject", async () => {
        expect(await fetchTwitchMetadata(vodMedia, vodUrl, async () => undefined)).toBeUndefined();
        expect(
            await fetchTwitchMetadata(vodMedia, vodUrl, async () => "<html><head></head></html>"),
        ).toBeUndefined();
        expect(
            await fetchTwitchMetadata(liveMedia, liveUrl, async () =>
                twitchPageHtml(offlineLiveGraph),
            ),
        ).toBeUndefined();
    });

    test("should reject when the ld+json does not match the schema", async () => {
        const graph = JSON.stringify({
            "@graph": [{ "@type": "VideoObject", name: 42 }],
        });

        await expect(
            fetchTwitchMetadata(vodMedia, vodUrl, async () => twitchPageHtml(graph)),
        ).rejects.toThrow();
    });
});
