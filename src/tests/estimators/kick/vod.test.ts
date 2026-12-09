import { describe, expect, jest, test } from "bun:test";

import { getMediaCache } from "@shared/extension/mediaCache";

import { estimateKick } from "@/entrypoints/background/platforms/kick";

import { stubFetch, stubFetchSequence } from "../../fetchStub";
import { MASTER_M3U8 } from "./helpers";

describe("estimateKick (vod)", () => {
    test("resolves UUID VODs via the v1 video API, caches the result, and serves cache hits without fetching", async () => {
        const uuid = "12345678-1234-1234-1234-123456789abc";
        const fetchedUrls: string[] = [];

        const fetchSpy = stubFetch((input) => {
            const url = input.toString();
            fetchedUrls.push(url);
            if (url === `https://kick.com/api/v1/video/${uuid}`) {
                return Response.json({
                    source: "https://cdn.kick.example/vod-master.m3u8",
                    livestream: { duration: 3_600_400 },
                });
            }
            if (url === "https://cdn.kick.example/vod-master.m3u8") {
                return new Response(MASTER_M3U8, { status: 200 });
            }
            return new Response("Not found", { status: 404 });
        });

        const first = await estimateKick({
            kind: "media",
            platform: "kick",
            contentType: "vod",
            mediaId: uuid,
            channelName: "xqc",
        });

        expect(first).toEqual({
            platform: "kick",
            contentType: "vod",
            title: "xqc",
            channelName: "xqc",
            channelUrl: "https://kick.com/xqc",
            durationSeconds: 3600,
            formats: [
                {
                    kind: "vod",
                    resolution: 1080,
                    sizeBytes: 2_880_000_000,
                    sizePerSecondBytes: 800_000,
                },
                {
                    kind: "vod",
                    resolution: 720,
                    sizeBytes: 1_080_000_000,
                    sizePerSecondBytes: 300_000,
                },
            ],
        });
        expect(fetchedUrls).toEqual([
            `https://kick.com/api/v1/video/${uuid}`,
            "https://cdn.kick.example/vod-master.m3u8",
        ]);
        expect(await getMediaCache("kick", uuid)).toEqual(first);

        fetchSpy.mockClear();
        const second = await estimateKick({
            kind: "media",
            platform: "kick",
            contentType: "vod",
            mediaId: uuid,
            channelName: "xqc",
        });

        expect(second).toEqual(first);
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    test("omits channel fields for UUID VODs without channelName and rejects channel-less slug VODs", async () => {
        stubFetchSequence([
            Response.json({
                source: "https://cdn.kick.example/uuid-only.m3u8",
                livestream: { duration: 600_000 },
            }),
            new Response(MASTER_M3U8, { status: 200 }),
        ]);

        const estimate = await estimateKick({
            kind: "media",
            platform: "kick",
            contentType: "vod",
            mediaId: "99999999-1234-1234-1234-123456789abc",
        });

        expect(estimate).toEqual({
            platform: "kick",
            contentType: "vod",
            durationSeconds: 600,
            formats: expect.any(Array),
        });

        await expect(
            estimateKick({
                kind: "media",
                platform: "kick",
                contentType: "vod",
                mediaId: "c7093a5c-some-slug-vod",
            }),
        ).rejects.toMatchObject({ name: "MediaEstimateError", code: "unsupported_url" });
    });

    test("resolves slug VODs via the v2 channel videos API", async () => {
        const slug = "c7093a5c-some-vod-title";
        const fetchedUrls: string[] = [];

        stubFetch((input) => {
            const url = input.toString();
            fetchedUrls.push(url);
            if (url === "https://kick.com/api/v2/channels/xqc/videos") {
                return Response.json([
                    {
                        slug: "other-vod",
                        source: "https://cdn.kick.example/other.m3u8",
                        duration: 120_000,
                    },
                    {
                        slug,
                        source: "https://cdn.kick.example/slug-master.m3u8",
                        duration: 90_600,
                    },
                ]);
            }
            if (url === "https://cdn.kick.example/slug-master.m3u8") {
                return new Response(MASTER_M3U8, { status: 200 });
            }
            return new Response("Not found", { status: 404 });
        });

        const data = await estimateKick({
            kind: "media",
            platform: "kick",
            contentType: "vod",
            mediaId: slug,
            channelName: "xqc",
        });

        expect(data).toEqual({
            platform: "kick",
            contentType: "vod",
            title: "xqc",
            channelName: "xqc",
            channelUrl: "https://kick.com/xqc",
            durationSeconds: 91,
            formats: [
                {
                    kind: "vod",
                    resolution: 1080,
                    sizeBytes: 72_800_000,
                    sizePerSecondBytes: 800_000,
                },
                {
                    kind: "vod",
                    resolution: 720,
                    sizeBytes: 27_300_000,
                    sizePerSecondBytes: 300_000,
                },
            ],
        });
        expect(fetchedUrls).toEqual([
            "https://kick.com/api/v2/channels/xqc/videos",
            "https://cdn.kick.example/slug-master.m3u8",
        ]);
    });

    test("classifies absent slug VODs, 404 UUID VODs, 403 restricted VODs, and network errors", async () => {
        stubFetch(() =>
            Response.json([
                {
                    slug: "different-vod",
                    source: "https://cdn.kick.example/other.m3u8",
                    duration: 120_000,
                },
            ]),
        );

        await expect(
            estimateKick({
                kind: "media",
                platform: "kick",
                contentType: "vod",
                mediaId: "missing-slug-vod",
                channelName: "xqc",
            }),
        ).rejects.toMatchObject({
            name: "MediaEstimateError",
            code: "unavailable",
            message: "Kick VOD not found in channel videos",
        });

        const uuid = "22222222-2222-3333-4444-555555555555";
        stubFetch(() => new Response("Not Found", { status: 404 }));
        await expect(
            estimateKick({
                kind: "media",
                platform: "kick",
                contentType: "vod",
                mediaId: uuid,
                channelName: "xqc",
            }),
        ).rejects.toMatchObject({
            name: "MediaEstimateError",
            code: "unavailable",
        });

        stubFetch(() => new Response("Forbidden", { status: 403 }));
        await expect(
            estimateKick({
                kind: "media",
                platform: "kick",
                contentType: "vod",
                mediaId: uuid,
                channelName: "xqc",
            }),
        ).rejects.toMatchObject({
            name: "MediaEstimateError",
            code: "restricted_content",
        });

        jest.useFakeTimers();
        stubFetch(() => {
            throw new Error("Connection reset");
        });
        await Promise.all([
            expect(
                estimateKick({
                    kind: "media",
                    platform: "kick",
                    contentType: "vod",
                    mediaId: uuid,
                    channelName: "xqc",
                }),
            ).rejects.toMatchObject({
                name: "MediaEstimateError",
                code: "network_error",
            }),
            jest.runAllTimersAsync(),
        ]);
    });

    test("throws when UUID VOD metadata has missing source, null livestream, or non-positive duration", async () => {
        const uuid = "abcdefab-1234-5678-90ab-abcdefabcdef";

        stubFetch(() => Response.json({ source: null, livestream: { duration: 10_000 } }));
        await expect(
            estimateKick({
                kind: "media",
                platform: "kick",
                contentType: "vod",
                mediaId: uuid,
                channelName: "xqc",
            }),
        ).rejects.toThrow("Kick VOD source not found");

        stubFetch(() =>
            Response.json({
                source: "https://cdn.kick.example/vod-master.m3u8",
                livestream: null,
            }),
        );
        await expect(
            estimateKick({
                kind: "media",
                platform: "kick",
                contentType: "vod",
                mediaId: uuid,
                channelName: "xqc",
            }),
        ).rejects.toThrow("Kick VOD duration not found");

        stubFetch((input) => {
            if (input.toString().includes("/api/v1/video/")) {
                return Response.json({
                    source: "https://cdn.kick.example/vod-master.m3u8",
                    livestream: { duration: 0 },
                });
            }
            return new Response(MASTER_M3U8, { status: 200 });
        });
        await expect(
            estimateKick({
                kind: "media",
                platform: "kick",
                contentType: "vod",
                mediaId: uuid,
                channelName: "xqc",
            }),
        ).rejects.toThrow("Kick VOD duration not found");
    });

    test("throws when master M3U8 has no playlists", async () => {
        const uuid = "11111111-2222-3333-4444-555555555555";

        stubFetch((input) => {
            if (input.toString().includes("/api/v1/video/")) {
                return Response.json({
                    source: "https://cdn.kick.example/empty.m3u8",
                    livestream: { duration: 60_000 },
                });
            }
            return new Response("#EXTM3U\n", { status: 200 });
        });

        await expect(
            estimateKick({
                kind: "media",
                platform: "kick",
                contentType: "vod",
                mediaId: uuid,
                channelName: "xqc",
            }),
        ).rejects.toThrow("No playlists found in master M3U8");
    });

    test("uses the session title for slug VODs and the API title for UUID VODs", async () => {
        const slug = "c7093a5c-session-title-vod";
        stubFetch((input) => {
            const url = input.toString();
            if (url === "https://kick.com/api/v2/channels/xqc/videos") {
                return Response.json([
                    {
                        slug,
                        source: "https://cdn.kick.example/slug-master.m3u8",
                        duration: 90_600,
                        session_title: "Ranked grind to Radiant",
                    },
                ]);
            }
            if (url === "https://cdn.kick.example/slug-master.m3u8") {
                return new Response(MASTER_M3U8, { status: 200 });
            }
            return new Response("Not found", { status: 404 });
        });

        const slugEstimate = await estimateKick({
            kind: "media",
            platform: "kick",
            contentType: "vod",
            mediaId: slug,
            channelName: "xqc",
        });

        expect(slugEstimate).toMatchObject({
            title: "Ranked grind to Radiant",
            channelName: "xqc",
        });

        const uuid = "33333333-2222-3333-4444-555555555555";
        stubFetch((input) => {
            const url = input.toString();
            if (url === `https://kick.com/api/v1/video/${uuid}`) {
                return Response.json({
                    source: "https://cdn.kick.example/uuid-master.m3u8",
                    livestream: { duration: 600_000 },
                    title: "Late night variety",
                });
            }
            if (url === "https://cdn.kick.example/uuid-master.m3u8") {
                return new Response(MASTER_M3U8, { status: 200 });
            }
            return new Response("Not found", { status: 404 });
        });

        const uuidEstimate = await estimateKick({
            kind: "media",
            platform: "kick",
            contentType: "vod",
            mediaId: uuid,
        });

        expect(uuidEstimate).toMatchObject({ title: "Late night variety" });
        expect(uuidEstimate).not.toHaveProperty("channelName");
    });
});
