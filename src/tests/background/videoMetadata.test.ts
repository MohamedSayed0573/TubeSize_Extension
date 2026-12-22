import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { parsePlatformUrl, toVideoKey } from "@shared/domain/platformUrl";

import { addVideoMetadata, clearDatabaseData, getVideoMetadataByVideoKey } from "@/db";
import { createVideoMetadataRecorder } from "@/entrypoints/background/usage/videoMetadata";

import { stubFetch, stubFetchSequence } from "../fetchStub";

const COOLDOWN_MS = 60_000;
const cleanups: Array<() => void> = [];
let clock = 0;
let recordVideoMetadata: ReturnType<typeof createVideoMetadataRecorder>["record"];
let backfillVideoMetadata: ReturnType<typeof createVideoMetadataRecorder>["backfill"];

beforeEach(() => {
    clock = 0;
    const recorder = createVideoMetadataRecorder({ now: () => clock, cooldownMs: COOLDOWN_MS });
    recordVideoMetadata = recorder.record;
    backfillVideoMetadata = recorder.backfill;
});

afterEach(async () => {
    while (cleanups.length > 0) cleanups.pop()?.();
    await clearDatabaseData();
});

function requireMedia(url: string) {
    const parsed = parsePlatformUrl(url);
    if (parsed?.kind !== "media") {
        throw new Error(`Expected media URL in test: ${url}`);
    }
    return parsed;
}

describe("recordVideoMetadata", () => {
    test("records Kick VOD metadata from fetched OG tags without re-parsing the URL", async () => {
        const fetchSpy = stubFetchSequence([
            new Response(
                `<html><head>
                    <meta property="og:title" content="xQc Live Stream" />
                    <meta property="og:image" content="https://kick.com/thumb.jpg" />
                </head></html>`,
                { status: 200 },
            ),
        ]);

        const vodUrl = "https://kick.com/xqc/videos/vod-98231";
        await recordVideoMetadata(requireMedia(vodUrl), vodUrl);

        expect(await getVideoMetadataByVideoKey(toVideoKey("kick", "vod-98231"))).toMatchObject({
            videoKey: toVideoKey("kick", "vod-98231"),
            type: "kick",
            contentType: "vod",
            channelName: "xqc",
            channelUrl: "https://kick.com/xqc",
            title: "xQc Live Stream",
            thumbnailUrl: "https://kick.com/thumb.jpg",
            url: vodUrl,
        });
        expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    test("falls back to Kick channel defaults when page fetch fails", async () => {
        stubFetchSequence([new Error("network failed")]);

        const liveUrl = "https://kick.com/xqc";
        await recordVideoMetadata(requireMedia(liveUrl), liveUrl);

        expect(await getVideoMetadataByVideoKey(toVideoKey("kick", "xqc"))).toMatchObject({
            videoKey: toVideoKey("kick", "xqc"),
            type: "kick",
            contentType: "live",
            channelName: "xqc",
            channelUrl: "https://kick.com/xqc",
            title: "xqc",
            thumbnailUrl: "",
            url: liveUrl,
        });
    });

    test("falls back to document title on Kick when og:title is missing and channelName on HTTP error", async () => {
        stubFetchSequence([
            new Response(`<html><head><title>  Kick Title Fallback  </title></head></html>`, {
                status: 200,
            }),
            new Response("Not found", { status: 404 }),
        ]);

        const vodUrl = "https://kick.com/xqc/videos/vod-title-fallback";
        await recordVideoMetadata(requireMedia(vodUrl), vodUrl);
        expect(
            await getVideoMetadataByVideoKey(toVideoKey("kick", "vod-title-fallback")),
        ).toMatchObject({
            type: "kick",
            contentType: "vod",
            title: "Kick Title Fallback",
            channelName: "xqc",
            thumbnailUrl: "",
            url: vodUrl,
        });

        const liveUrl = "https://kick.com/offlinekick";
        await recordVideoMetadata(requireMedia(liveUrl), liveUrl);
        expect(await getVideoMetadataByVideoKey(toVideoKey("kick", "offlinekick"))).toMatchObject({
            type: "kick",
            contentType: "live",
            title: "offlinekick",
            channelName: "offlinekick",
            thumbnailUrl: "",
            url: liveUrl,
        });
    });

    test("falls back cleanly for Kick UUID VODs without channelName", async () => {
        const uuid = "66666666-7777-8888-9999-aaaaaaaaaaaa";
        stubFetchSequence([new Response("Not found", { status: 404 })]);

        const url = `https://kick.com/video/${uuid}`;
        await recordVideoMetadata(requireMedia(url), url);
        expect(await getVideoMetadataByVideoKey(toVideoKey("kick", uuid))).toMatchObject({
            type: "kick",
            contentType: "vod",
            title: "Kick",
            channelName: "",
            channelUrl: "",
            url,
        });
    });

    test("skips persisting Twitch metadata when page fetch returns a non-OK status", async () => {
        stubFetchSequence([new Response("Not found", { status: 404 })]);

        const liveUrl = "https://www.twitch.tv/missingchannel";
        await recordVideoMetadata(requireMedia(liveUrl), liveUrl);

        expect(
            await getVideoMetadataByVideoKey(toVideoKey("twitch", "missingchannel")),
        ).toBeUndefined();
    });

    test("records Twitch live and VOD metadata using parsed media identity", async () => {
        const liveLdJson = JSON.stringify({
            "@graph": [
                {
                    "@type": "VideoObject",
                    description: "Ranked grind",
                    thumbnailUrl: "https://static-cdn.jtvnw.net/previews-ttv/live_user_shroud.jpg",
                },
            ],
        });
        const vodLdJson = JSON.stringify({
            "@graph": [
                {
                    "@type": "VideoObject",
                    name: "Grand Finals - shroud on Twitch",
                    thumbnailUrl: "https://static-cdn.jtvnw.net/cf_vods/thumb.jpg",
                },
            ],
        });
        stubFetchSequence([
            new Response(`<script type="application/ld+json">${liveLdJson}</script>`, {
                status: 200,
            }),
            new Response(`<script type="application/ld+json">${vodLdJson}</script>`, {
                status: 200,
            }),
        ]);

        const liveUrl = "https://www.twitch.tv/shroud";
        await recordVideoMetadata(requireMedia(liveUrl), liveUrl);
        expect(await getVideoMetadataByVideoKey(toVideoKey("twitch", "shroud"))).toMatchObject({
            videoKey: toVideoKey("twitch", "shroud"),
            type: "twitch",
            contentType: "live",
            channelName: "shroud",
            channelUrl: "https://www.twitch.tv/shroud",
            title: "Ranked grind",
            url: liveUrl,
        });

        const vodUrl = "https://www.twitch.tv/videos/2748008198";
        await recordVideoMetadata(requireMedia(vodUrl), vodUrl);
        expect(await getVideoMetadataByVideoKey(toVideoKey("twitch", "2748008198"))).toMatchObject({
            videoKey: toVideoKey("twitch", "2748008198"),
            type: "twitch",
            contentType: "vod",
            channelName: "shroud",
            channelUrl: "https://www.twitch.tv/shroud",
            title: "Grand Finals - shroud on Twitch",
            url: vodUrl,
        });
    });

    test("skips fetching when metadata already exists in IndexedDB", async () => {
        const fetchSpy = stubFetchSequence([]);

        await addVideoMetadata({
            type: "youtube",
            mediaId: "dQw4w9WgXcQ",
            title: "Cached Title",
            channelName: "Cached Channel",
            channelUrl: "https://www.youtube.com/@cached",
            thumbnailUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
        });

        const url = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
        await recordVideoMetadata(requireMedia(url), url);

        expect(fetchSpy).not.toHaveBeenCalled();
    });

    test("records YouTube metadata from fetched watch HTML", async () => {
        const ytJson = fs
            .readFileSync(
                path.join(process.cwd(), "src", "tests", "assets", "ytInitialPlayerResponse.json"),
                "utf8",
            )
            .trim();
        const fetchSpy = stubFetchSequence([
            new Response(`<script>var ytInitialPlayerResponse = ${ytJson};</script>`, {
                status: 200,
            }),
        ]);

        const url = "https://www.youtube.com/watch?v=I82j7AzMU80";
        await recordVideoMetadata(requireMedia(url), url);

        expect(
            await getVideoMetadataByVideoKey(toVideoKey("youtube", "I82j7AzMU80")),
        ).toMatchObject({
            videoKey: toVideoKey("youtube", "I82j7AzMU80"),
            type: "youtube",
            title: "How does Claude Code *actually* work?",
            channelName: "Theo - t3․gg",
        });
        expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    test("does not throw or persist YouTube metadata when fetch fails", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        stubFetchSequence([new Response("Not found", { status: 404 })]);

        const url = "https://www.youtube.com/watch?v=I82j7AzMU80";
        await recordVideoMetadata(requireMedia(url), url);

        expect(
            await getVideoMetadataByVideoKey(toVideoKey("youtube", "I82j7AzMU80")),
        ).toBeUndefined();
    });

    test("deduplicates concurrent fetches for the same VideoKey while allowing distinct keys in parallel", async () => {
        let resolveTwitch!: (value: Response) => void;
        let resolveKick!: (value: Response) => void;
        const twitchPromise = new Promise<Response>((resolve) => {
            resolveTwitch = resolve;
        });
        const kickPromise = new Promise<Response>((resolve) => {
            resolveKick = resolve;
        });

        const calls: string[] = [];
        stubFetch((input) => {
            const target = input.toString();
            calls.push(target);
            if (target === "https://www.twitch.tv/shroud") return twitchPromise;
            if (target === "https://kick.com/xqc") return kickPromise;
            return Promise.reject(new Error(`Unexpected URL: ${target}`));
        });

        const twitchUrl = "https://www.twitch.tv/shroud";
        const kickUrl = "https://kick.com/xqc";
        const twitchMedia = requireMedia(twitchUrl);
        const kickMedia = requireMedia(kickUrl);

        const p1 = recordVideoMetadata(twitchMedia, twitchUrl);
        const p2 = recordVideoMetadata(twitchMedia, twitchUrl);
        const p3 = recordVideoMetadata(twitchMedia, twitchUrl);
        const pKick = recordVideoMetadata(kickMedia, kickUrl);

        expect(p2).toBe(p1);
        expect(p3).toBe(p1);

        const twitchLdJson = JSON.stringify({
            "@graph": [
                {
                    "@type": "VideoObject",
                    description: "Live FPS",
                    thumbnailUrl: "https://static-cdn.jtvnw.net/shroud.jpg",
                },
            ],
        });
        resolveTwitch(
            new Response(`<script type="application/ld+json">${twitchLdJson}</script>`, {
                status: 200,
            }),
        );
        resolveKick(
            new Response(
                `<html><head><meta property="og:title" content="xQc Live" /></head></html>`,
                { status: 200 },
            ),
        );

        await Promise.all([p1, p2, p3, pKick]);

        expect(calls.filter((u) => u === twitchUrl)).toHaveLength(1);
        expect(calls.filter((u) => u === kickUrl)).toHaveLength(1);
        expect(await getVideoMetadataByVideoKey(toVideoKey("twitch", "shroud"))).toMatchObject({
            title: "Live FPS",
        });
        expect(await getVideoMetadataByVideoKey(toVideoKey("kick", "xqc"))).toMatchObject({
            title: "xQc Live",
        });
    });

    test("retries a failed fetch only after the cooldown and then persists", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        const twitchLdJson = JSON.stringify({
            "@graph": [
                {
                    "@type": "VideoObject",
                    description: "Recovered stream",
                    thumbnailUrl: "https://static-cdn.jtvnw.net/shroud.jpg",
                },
            ],
        });
        const fetchSpy = stubFetchSequence([
            new Error("temporary outage"),
            new Response(`<script type="application/ld+json">${twitchLdJson}</script>`, {
                status: 200,
            }),
        ]);

        const liveUrl = "https://www.twitch.tv/shroud";
        const media = requireMedia(liveUrl);

        await recordVideoMetadata(media, liveUrl);
        expect(await getVideoMetadataByVideoKey(toVideoKey("twitch", "shroud"))).toBeUndefined();

        clock = COOLDOWN_MS - 1;
        await recordVideoMetadata(media, liveUrl);
        expect(fetchSpy).toHaveBeenCalledTimes(1);

        clock = COOLDOWN_MS;
        await recordVideoMetadata(media, liveUrl);
        expect(await getVideoMetadataByVideoKey(toVideoKey("twitch", "shroud"))).toMatchObject({
            title: "Recovered stream",
        });
        expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    test("aborts stalled page fetches on timeout and retries after the cooldown", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        const twitchLdJson = JSON.stringify({
            "@graph": [
                {
                    "@type": "VideoObject",
                    description: "Unstuck stream",
                    thumbnailUrl: "https://static-cdn.jtvnw.net/shroud.jpg",
                },
            ],
        });

        let attempt = 0;
        const fetchSpy = stubFetch((_input, init) => {
            attempt += 1;
            if (attempt === 1) {
                return new Promise<Response>((_resolve, reject) => {
                    init?.signal?.addEventListener("abort", () => {
                        reject(new DOMException("Aborted", "AbortError"));
                    });
                });
            }
            return Promise.resolve(
                new Response(`<script type="application/ld+json">${twitchLdJson}</script>`, {
                    status: 200,
                }),
            );
        });

        const liveUrl = "https://www.twitch.tv/shroud";
        const media = requireMedia(liveUrl);

        await recordVideoMetadata(media, liveUrl, { timeoutMs: 25 });
        expect(await getVideoMetadataByVideoKey(toVideoKey("twitch", "shroud"))).toBeUndefined();

        clock = COOLDOWN_MS;
        await recordVideoMetadata(media, liveUrl, { timeoutMs: 25 });
        expect(await getVideoMetadataByVideoKey(toVideoKey("twitch", "shroud"))).toMatchObject({
            title: "Unstuck stream",
        });
        expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    test("does not refetch within the cooldown when a page yields no metadata", async () => {
        const fetchSpy = stubFetch(() =>
            Promise.resolve(new Response("<html>no VideoObject</html>", { status: 200 })),
        );

        const liveUrl = "https://www.twitch.tv/offlinechannel";
        const media = requireMedia(liveUrl);
        await recordVideoMetadata(media, liveUrl);
        await recordVideoMetadata(media, liveUrl);
        clock = COOLDOWN_MS - 1;
        await recordVideoMetadata(media, liveUrl);
        expect(fetchSpy).toHaveBeenCalledTimes(1);

        clock = COOLDOWN_MS;
        await recordVideoMetadata(media, liveUrl);
        expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    test("does not refetch within the cooldown after an expected YouTube failure", async () => {
        const fetchSpy = stubFetch(() =>
            Promise.resolve(new Response("Too many requests", { status: 429 })),
        );

        const url = "https://www.youtube.com/watch?v=I82j7AzMU80";
        const media = requireMedia(url);
        await recordVideoMetadata(media, url);
        const callsAfterFirst = fetchSpy.mock.calls.length;
        await recordVideoMetadata(media, url);

        expect(callsAfterFirst).toBeGreaterThan(0);
        expect(fetchSpy).toHaveBeenCalledTimes(callsAfterFirst);
        expect(
            await getVideoMetadataByVideoKey(toVideoKey("youtube", "I82j7AzMU80")),
        ).toBeUndefined();
    });

    test("force bypasses the failure cooldown", async () => {
        const fetchSpy = stubFetch(() =>
            Promise.resolve(new Response("<html>no VideoObject</html>", { status: 200 })),
        );

        const liveUrl = "https://www.twitch.tv/offlinechannel";
        const media = requireMedia(liveUrl);
        await recordVideoMetadata(media, liveUrl);
        await recordVideoMetadata(media, liveUrl, { force: true });
        expect(fetchSpy).toHaveBeenCalledTimes(2);

        await backfillVideoMetadata([toVideoKey("twitch", "offlinechannel")]);
        expect(fetchSpy).toHaveBeenCalledTimes(3);
    });

    test("skips IndexedDB and fetch once a VideoKey is stored", async () => {
        const twitchLdJson = JSON.stringify({
            "@graph": [{ "@type": "VideoObject", description: "Stored stream" }],
        });
        const fetchSpy = stubFetchSequence([
            new Response(`<script type="application/ld+json">${twitchLdJson}</script>`, {
                status: 200,
            }),
        ]);

        const liveUrl = "https://www.twitch.tv/shroud";
        const media = requireMedia(liveUrl);
        await recordVideoMetadata(media, liveUrl);
        expect(await getVideoMetadataByVideoKey(toVideoKey("twitch", "shroud"))).toMatchObject({
            title: "Stored stream",
        });

        // A stored VideoKey resolves without awaiting IndexedDB, so a cleared
        // table is not re-read or refetched within this recorder's lifetime.
        await clearDatabaseData();
        clock = COOLDOWN_MS * 10;
        await recordVideoMetadata(media, liveUrl);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(await getVideoMetadataByVideoKey(toVideoKey("twitch", "shroud"))).toBeUndefined();
    });
});

describe("backfillVideoMetadata", () => {
    test("fills missing metadata, repairs incomplete metadata, and skips valid entries", async () => {
        const twitchLdJson = JSON.stringify({
            "@graph": [
                {
                    "@type": "VideoObject",
                    description: "Recovered live title",
                    thumbnailUrl: "https://static-cdn.jtvnw.net/shroud.jpg",
                },
            ],
        });
        const fetchSpy = stubFetch((input) => {
            const url = input.toString();
            if (url === "https://www.twitch.tv/shroud") {
                return Promise.resolve(
                    new Response(`<script type="application/ld+json">${twitchLdJson}</script>`, {
                        status: 200,
                    }),
                );
            }
            if (url === "https://kick.com/xqc/videos/vod-1") {
                return Promise.resolve(
                    new Response(
                        `<html><head>
                            <meta property="og:title" content="Repaired Kick VOD" />
                            <meta property="og:image" content="https://kick.com/thumb.jpg" />
                        </head></html>`,
                        { status: 200 },
                    ),
                );
            }
            return Promise.reject(new Error(`Unexpected URL: ${url}`));
        });

        await addVideoMetadata({
            type: "youtube",
            mediaId: "dQw4w9WgXcQ",
            title: "Valid Video",
            channelName: "Channel",
            channelUrl: "https://www.youtube.com/@channel",
            thumbnailUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
        });
        await addVideoMetadata({
            type: "kick",
            mediaId: "vod-1",
            contentType: "vod",
            title: "xqc",
            channelName: "xqc",
            channelUrl: "https://kick.com/xqc",
            thumbnailUrl: "",
            url: "https://kick.com/xqc/videos/vod-1",
        });

        await backfillVideoMetadata([
            toVideoKey("youtube", "dQw4w9WgXcQ"),
            toVideoKey("twitch", "shroud"),
            toVideoKey("kick", "vod-1"),
        ]);

        expect(fetchSpy).toHaveBeenCalledTimes(2);
        expect(await getVideoMetadataByVideoKey(toVideoKey("twitch", "shroud"))).toMatchObject({
            title: "Recovered live title",
            thumbnailUrl: "https://static-cdn.jtvnw.net/shroud.jpg",
        });
        expect(await getVideoMetadataByVideoKey(toVideoKey("kick", "vod-1"))).toMatchObject({
            title: "Repaired Kick VOD",
            thumbnailUrl: "https://kick.com/thumb.jpg",
        });
    });

    test("repairs a legacy mixed-case Twitch VideoKey under that exact key", async () => {
        const twitchLdJson = JSON.stringify({
            "@graph": [
                {
                    "@type": "VideoObject",
                    description: "Legacy live title",
                    thumbnailUrl: "https://static-cdn.jtvnw.net/shroud.jpg",
                },
            ],
        });
        const fetchSpy = stubFetch((input) =>
            input.toString() === "https://www.twitch.tv/shroud"
                ? Promise.resolve(
                      new Response(`<script type="application/ld+json">${twitchLdJson}</script>`, {
                          status: 200,
                      }),
                  )
                : Promise.reject(new Error(`Unexpected URL: ${input.toString()}`)),
        );
        await addVideoMetadata({
            type: "twitch",
            mediaId: "shroud",
            contentType: "live",
            title: "Complete lowercase row",
            channelName: "shroud",
            channelUrl: "https://www.twitch.tv/shroud",
            thumbnailUrl: "https://static-cdn.jtvnw.net/other.jpg",
        });

        await backfillVideoMetadata([toVideoKey("twitch", "Shroud")]);

        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(await getVideoMetadataByVideoKey(toVideoKey("twitch", "Shroud"))).toMatchObject({
            title: "Legacy live title",
            channelName: "shroud",
            channelUrl: "https://www.twitch.tv/shroud",
        });
        expect(await getVideoMetadataByVideoKey(toVideoKey("twitch", "shroud"))).toMatchObject({
            title: "Complete lowercase row",
        });
    });

    test("repairs the legacy Twitch Channel placeholder but leaves channel-less Kick VODs alone", async () => {
        const vodLdJson = JSON.stringify({
            "@graph": [
                {
                    "@type": "VideoObject",
                    name: "Grand Finals - shroud on Twitch",
                    thumbnailUrl: "https://static-cdn.jtvnw.net/cf_vods/thumb.jpg",
                },
            ],
        });
        const fetchSpy = stubFetch((input) =>
            input.toString() === "https://www.twitch.tv/videos/2748008198"
                ? Promise.resolve(
                      new Response(`<script type="application/ld+json">${vodLdJson}</script>`, {
                          status: 200,
                      }),
                  )
                : Promise.reject(new Error(`Unexpected URL: ${input.toString()}`)),
        );
        const kickUuid = "66666666-7777-8888-9999-aaaaaaaaaaaa";
        await addVideoMetadata({
            type: "twitch",
            mediaId: "2748008198",
            contentType: "vod",
            title: "Grand Finals",
            channelName: "Twitch Channel",
            channelUrl: "https://www.twitch.tv/Twitch Channel",
            thumbnailUrl: "https://static-cdn.jtvnw.net/cf_vods/old.jpg",
            url: "https://www.twitch.tv/videos/2748008198",
        });
        await addVideoMetadata({
            type: "kick",
            mediaId: kickUuid,
            contentType: "vod",
            title: "Kick VOD",
            channelName: "",
            channelUrl: "",
            thumbnailUrl: "https://kick.com/thumb.jpg",
            url: `https://kick.com/video/${kickUuid}`,
        });

        await backfillVideoMetadata([
            toVideoKey("twitch", "2748008198"),
            toVideoKey("kick", kickUuid),
        ]);

        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(await getVideoMetadataByVideoKey(toVideoKey("twitch", "2748008198"))).toMatchObject({
            channelName: "shroud",
            channelUrl: "https://www.twitch.tv/shroud",
        });
    });

    test("keeps existing incomplete metadata when retry still yields incomplete fallback", async () => {
        stubFetchSequence([new Response("Not found", { status: 404 })]);

        await addVideoMetadata({
            type: "kick",
            mediaId: "xqc",
            contentType: "live",
            title: "Previous Title",
            channelName: "xqc",
            channelUrl: "https://kick.com/xqc",
            thumbnailUrl: "",
            url: "https://kick.com/xqc",
        });

        await backfillVideoMetadata([toVideoKey("kick", "xqc")]);

        expect(await getVideoMetadataByVideoKey(toVideoKey("kick", "xqc"))).toMatchObject({
            title: "Previous Title",
            thumbnailUrl: "",
        });
    });
});
