import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { getMediaCache } from "@shared/extension/mediaCache";
import { Effect } from "effect";

import { estimateKick } from "@/entrypoints/background/platforms/kick";

import { effectTest, runThroughWaits } from "../../effectTest";
import { stubFetch } from "../../fetchStub";
import { MASTER_M3U8 } from "./helpers";

function readAsset(name: string): string {
    return fs.readFileSync(path.join(process.cwd(), "src", "tests", "assets", name), "utf8");
}

const WESTCOL_UUID = "01a28554-f050-7e12-a21a-fc7229a2bfc1";
const WESTCOL_PAGE_URL = `https://kick.com/westcol/videos/${WESTCOL_UUID}`;
const WESTCOL_MASTER_URL =
    "https://stream.kick.com/3c81249a5ce0/ivs/v1/196233775518/HI3SOyCkV16f/2026/12/17/18/47/vYz4pkl3p0Cn/media/hls/master.m3u8";
const WESTCOL_DURATION_SECONDS = 13 * 3600 + 8 * 60 + 28;

const PAGE_URL = "https://kick.com/xqc/videos/12345678-1234-1234-1234-123456789abc";
const MASTER_URL = "https://cdn.kick.example/vod-master.m3u8";

function vodMedia(mediaId: string, channelName?: string) {
    return {
        kind: "media",
        platform: "kick",
        contentType: "vod",
        mediaId,
        ...(channelName ? { channelName } : {}),
    } as const;
}

function vodPageHtml(videoObject: Record<string, unknown>): string {
    const jsonLd = JSON.stringify({
        "@context": "https://schema.org",
        "@graph": [{ "@type": "VideoObject", ...videoObject }],
    });
    return `<html><head><script type="application/ld+json">${jsonLd}</script></head></html>`;
}

function stubVodPage(pageHtml: string, master = MASTER_M3U8) {
    return stubFetch((input) => {
        const url = input.toString();
        if (url === PAGE_URL) return new Response(pageHtml, { status: 200 });
        if (url === MASTER_URL) return new Response(master, { status: 200 });
        return new Response("Not found", { status: 404 });
    });
}

describe("estimateKick (vod)", () => {
    test(
        "reads the playlist, duration and title from a real VOD page, caches the result, and serves cache hits without fetching",
        effectTest(function* () {
            const fetchedUrls: string[] = [];
            const fetchSpy = stubFetch((input) => {
                const url = input.toString();
                fetchedUrls.push(url);
                if (url === WESTCOL_PAGE_URL) {
                    return new Response(readAsset("kick-vod.html"), { status: 200 });
                }
                if (url === WESTCOL_MASTER_URL) {
                    return new Response(readAsset("kick-vod-master.m3u8"), { status: 200 });
                }
                return new Response("Not found", { status: 404 });
            });

            const first = yield* estimateKick(vodMedia(WESTCOL_UUID, "westcol"));

            expect(first).toEqual({
                platform: "kick",
                contentType: "vod",
                title: "EN BUENOS AIRES ARGENTINA CON LA CREW",
                channelName: "westcol",
                channelUrl: "https://kick.com/westcol",
                durationSeconds: WESTCOL_DURATION_SECONDS,
                formats: [
                    {
                        kind: "vod",
                        resolution: 1080,
                        sizeBytes: Math.round((9_315_242 / 8) * WESTCOL_DURATION_SECONDS),
                        sizePerSecondBytes: 9_315_242 / 8,
                    },
                    {
                        kind: "vod",
                        resolution: 720,
                        sizeBytes: Math.round((3_486_276 / 8) * WESTCOL_DURATION_SECONDS),
                        sizePerSecondBytes: 3_486_276 / 8,
                    },
                ],
            });
            expect(fetchedUrls).toEqual([WESTCOL_PAGE_URL, WESTCOL_MASTER_URL]);
            expect(yield* Effect.promise(() => getMediaCache("kick", WESTCOL_UUID))).toEqual(first);

            fetchSpy.mockClear();
            expect(yield* estimateKick(vodMedia(WESTCOL_UUID, "westcol"))).toEqual(first);
            expect(fetchSpy).not.toHaveBeenCalled();
        }),
    );

    test(
        "falls back to the channel name when the VideoObject has no name",
        effectTest(function* () {
            stubVodPage(vodPageHtml({ contentUrl: MASTER_URL, duration: "PT1H" }));

            expect(
                yield* estimateKick(vodMedia("12345678-1234-1234-1234-123456789abc", "xqc")),
            ).toMatchObject({ title: "xqc", durationSeconds: 3600 });
        }),
    );

    test(
        "rejects VOD links without a channel name as unsupported without fetching",
        effectTest(function* () {
            const fetchSpy = stubFetch(() => new Response("Not found", { status: 404 }));

            expect(
                yield* Effect.flip(estimateKick(vodMedia("99999999-1234-1234-1234-123456789abc"))),
            ).toMatchObject({ name: "MediaEstimateError", code: "unsupported_url" });
            expect(fetchSpy).not.toHaveBeenCalled();
        }),
    );

    test.each([
        ["no VideoObject", "<html><head><title>Kick</title></head></html>"],
        ["a missing contentUrl", vodPageHtml({ duration: "PT1H" })],
        ["a zero duration", vodPageHtml({ contentUrl: MASTER_URL, duration: "PT0S" })],
        ["an invalid duration", vodPageHtml({ contentUrl: MASTER_URL, duration: "13:08:28" })],
    ])(
        "classifies a VOD page with %s as unavailable",
        effectTest(function* (_case, pageHtml) {
            stubVodPage(pageHtml);

            expect(
                yield* Effect.flip(
                    estimateKick(vodMedia("12345678-1234-1234-1234-123456789abc", "xqc")),
                ),
            ).toMatchObject({ name: "MediaEstimateError", code: "unavailable" });
        }),
    );

    test.each(["53fc3840-some-old-vod-title", "..%2F..%2Flogout"])(
        "classifies the non-UUID VOD ID %s as unavailable without fetching",
        effectTest(function* (mediaId) {
            const fetchSpy = stubFetch(() => new Response("Video Not Found", { status: 404 }));

            expect(yield* Effect.flip(estimateKick(vodMedia(mediaId, "xqc")))).toMatchObject({
                name: "MediaEstimateError",
                code: "unavailable",
            });
            expect(fetchSpy).not.toHaveBeenCalled();
        }),
    );

    test(
        "classifies 404 pages, 403 restricted VODs, and network errors",
        effectTest(function* () {
            const uuid = "22222222-2222-3333-4444-555555555555";
            stubFetch(() => new Response("Video Not Found", { status: 404 }));
            expect(yield* Effect.flip(estimateKick(vodMedia(uuid, "xqc")))).toMatchObject({
                name: "MediaEstimateError",
                code: "unavailable",
            });

            stubFetch(() => new Response("Forbidden", { status: 403 }));
            expect(yield* Effect.flip(estimateKick(vodMedia(uuid, "xqc")))).toMatchObject({
                name: "MediaEstimateError",
                code: "restricted_content",
            });

            stubFetch(() => {
                throw new Error("Connection reset");
            });
            expect(
                yield* Effect.flip(runThroughWaits(estimateKick(vodMedia(uuid, "xqc")))),
            ).toMatchObject({
                name: "MediaEstimateError",
                code: "network_error",
            });
        }),
    );

    test(
        "throws when master M3U8 has no playlists",
        effectTest(function* () {
            stubVodPage(vodPageHtml({ contentUrl: MASTER_URL, duration: "PT1M" }), "#EXTM3U\n");

            expect(
                yield* Effect.flip(
                    estimateKick(vodMedia("12345678-1234-1234-1234-123456789abc", "xqc")),
                ),
            ).toMatchObject({
                message: expect.stringContaining("No playlists found in master M3U8"),
            });
        }),
    );
});
