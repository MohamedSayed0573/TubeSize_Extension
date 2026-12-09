import { afterEach, describe, expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { parsePlatformUrl, toVideoKey } from "@shared/domain/platformUrl";
import type { PlatformWatchRow } from "@shared/domain/usageAggregation";
import {
    LIVE_METADATA_REFRESH_MS,
    collectBackfillVideoKeys,
    getMetadataRefreshReason,
} from "@shared/domain/videoMetadataPolicy";
import { toDateKey } from "@shared/utils/dateUtils";

import {
    addVideoMetadata,
    addWatchHistory,
    clearDatabaseData,
    getVideoMetadataByVideoKey,
} from "@/db";
import {
    METADATA_RATE_LIMIT_COOLDOWN_MS,
    METADATA_RETRY_BASE_MS,
    backfillWatchHistoryMetadata,
    recordVideoMetadata,
    resetMetadataRetryState,
} from "@/entrypoints/background/usage/videoMetadata";

import { stubFetch, stubFetchSequence } from "../fetchStub";

const cleanups: Array<() => void> = [];

afterEach(async () => {
    while (cleanups.length > 0) cleanups.pop()?.();
    resetMetadataRetryState();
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

    test("clears in-flight entry after a failed fetch so a later attempt retries and persists", async () => {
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

        await recordVideoMetadata(media, liveUrl);
        expect(await getVideoMetadataByVideoKey(toVideoKey("twitch", "shroud"))).toMatchObject({
            title: "Recovered stream",
        });
        expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    test("aborts stalled page fetches on timeout and releases the in-flight key for retry", async () => {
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

        await recordVideoMetadata(media, liveUrl, { timeoutMs: 25 });
        expect(await getVideoMetadataByVideoKey(toVideoKey("twitch", "shroud"))).toMatchObject({
            title: "Unstuck stream",
        });
        expect(fetchSpy).toHaveBeenCalledTimes(2);
    });
});

const NOW = 1_700_000_000_000;

const YOUTUBE_LIVE_JSON = fs
    .readFileSync(
        path.join(process.cwd(), "src", "tests", "assets", "ytInitialPlayerResponseLive.json"),
        "utf8",
    )
    .trim();

function kickHtml(title: string, thumbnailUrl = ""): Response {
    return new Response(
        `<html><head><meta property="og:title" content="${title}" /><meta property="og:image" content="${thumbnailUrl}" /></head></html>`,
        { status: 200 },
    );
}

function makeRow(mediaId: string, overrides: Partial<PlatformWatchRow> = {}): PlatformWatchRow {
    return {
        mediaId,
        usage: 1,
        date: toDateKey("2026-01-01")!,
        title: undefined,
        thumbnailUrl: undefined,
        channelName: undefined,
        channelUrl: undefined,
        ...overrides,
    };
}

describe("metadata freshness policy", () => {
    test("treats blank titles as missing and live metadata as stale after the live window", () => {
        expect(getMetadataRefreshReason(undefined, NOW)).toBe("missing");
        expect(getMetadataRefreshReason({ title: "" }, NOW)).toBe("missing");
        expect(getMetadataRefreshReason({ title: "VOD", contentType: "vod" }, NOW)).toBeUndefined();
        expect(
            getMetadataRefreshReason({ title: "Live", contentType: "live", fetchedAt: NOW }, NOW),
        ).toBeUndefined();
        expect(
            getMetadataRefreshReason(
                {
                    title: "Live",
                    contentType: "live",
                    fetchedAt: NOW - LIVE_METADATA_REFRESH_MS,
                },
                NOW,
            ),
        ).toBe("stale_live");
        expect(getMetadataRefreshReason({ title: "Live", contentType: "live" }, NOW)).toBe(
            "stale_live",
        );
    });

    test("collects deduplicated keys only for rows that need a refresh", () => {
        const rows = [
            makeRow("a"),
            makeRow("a"),
            makeRow("b", { title: "Fresh VOD" }),
            makeRow("c", {
                title: "Stale live",
                contentType: "live",
                fetchedAt: NOW - LIVE_METADATA_REFRESH_MS,
            }),
        ];

        expect(collectBackfillVideoKeys("kick", rows, NOW)).toEqual([
            toVideoKey("kick", "a"),
            toVideoKey("kick", "c"),
        ]);
    });
});

describe("metadata refresh and back-fill", () => {
    test("records YouTube contentType and fetchedAt", async () => {
        stubFetchSequence([
            new Response(`<script>var ytInitialPlayerResponse = ${YOUTUBE_LIVE_JSON};</script>`, {
                status: 200,
            }),
        ]);

        const url = "https://www.youtube.com/watch?v=feSFplc7tMY";
        await recordVideoMetadata(requireMedia(url), url, { now: NOW });

        expect(
            await getVideoMetadataByVideoKey(toVideoKey("youtube", "feSFplc7tMY")),
        ).toMatchObject({
            contentType: "live",
            fetchedAt: NOW,
        });
    });

    test("refreshes stale livestream metadata and updates title, thumbnail and fetchedAt", async () => {
        const url = "https://kick.com/xqc";
        const key = toVideoKey("kick", "xqc");
        await addVideoMetadata({
            type: "kick",
            mediaId: "xqc",
            contentType: "live",
            title: "Old title",
            channelName: "xqc",
            channelUrl: "https://kick.com/xqc",
            thumbnailUrl: "https://kick.com/old.jpg",
            url,
            fetchedAt: NOW - LIVE_METADATA_REFRESH_MS - 1,
        });

        const fetchSpy = stubFetchSequence([kickHtml("New title", "https://kick.com/new.jpg")]);

        await recordVideoMetadata(requireMedia(url), url, { now: NOW });

        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(await getVideoMetadataByVideoKey(key)).toMatchObject({
            title: "New title",
            thumbnailUrl: "https://kick.com/new.jpg",
            fetchedAt: NOW,
        });
    });

    test("skips refreshing fresh livestream and VOD metadata", async () => {
        const liveUrl = "https://kick.com/freshlive";
        const vodUrl = "https://kick.com/freshvod/videos/vod-1";
        await addVideoMetadata({
            type: "kick",
            mediaId: "freshlive",
            contentType: "live",
            title: "Fresh live",
            channelName: "freshlive",
            channelUrl: "https://kick.com/freshlive",
            thumbnailUrl: "",
            url: liveUrl,
            fetchedAt: NOW - 1000,
        });
        await addVideoMetadata({
            type: "kick",
            mediaId: "vod-1",
            contentType: "vod",
            title: "Fresh VOD",
            channelName: "freshvod",
            channelUrl: "https://kick.com/freshvod",
            thumbnailUrl: "",
            url: vodUrl,
            fetchedAt: 0,
        });

        const fetchSpy = stubFetch(() => {
            throw new Error("fetch should not run");
        });

        await recordVideoMetadata(requireMedia(liveUrl), liveUrl, { now: NOW });
        await recordVideoMetadata(requireMedia(vodUrl), vodUrl, { now: NOW });

        expect(fetchSpy).not.toHaveBeenCalled();
    });

    test("preserves stale Kick livestream metadata when a refresh fetch fails", async () => {
        const url = "https://kick.com/offlinechannel";
        const key = toVideoKey("kick", "offlinechannel");
        await addVideoMetadata({
            type: "kick",
            mediaId: "offlinechannel",
            contentType: "live",
            title: "Still live title",
            channelName: "offlinechannel",
            channelUrl: "https://kick.com/offlinechannel",
            thumbnailUrl: "https://kick.com/still.jpg",
            url,
            fetchedAt: NOW - LIVE_METADATA_REFRESH_MS - 1,
        });

        stubFetchSequence([new Response("Not found", { status: 404 })]);

        await recordVideoMetadata(requireMedia(url), url, { now: NOW });

        expect(await getVideoMetadataByVideoKey(key)).toMatchObject({
            title: "Still live title",
            thumbnailUrl: "https://kick.com/still.jpg",
            fetchedAt: NOW - LIVE_METADATA_REFRESH_MS - 1,
        });
    });

    test("back-fills explicitly requested missing metadata", async () => {
        const key = toVideoKey("kick", "backfillchan");
        stubFetchSequence([kickHtml("Backfilled", "https://kick.com/backfill.jpg")]);

        const result = await backfillWatchHistoryMetadata({
            videoKeys: [key, key],
            now: NOW,
        });

        expect(result).toEqual({ attempted: 1, updated: 1, failed: 0 });
        expect(await getVideoMetadataByVideoKey(key)).toMatchObject({
            title: "Backfilled",
            fetchedAt: NOW,
        });
    });

    test("back-fills missing metadata discovered in the recent watch-history window", async () => {
        const key = toVideoKey("kick", "scanchan");
        await addWatchHistory({ [key]: 5000 });
        stubFetchSequence([kickHtml("Scanned")]);

        const result = await backfillWatchHistoryMetadata({ now: NOW });

        expect(result).toEqual({ attempted: 1, updated: 1, failed: 0 });
        expect(await getVideoMetadataByVideoKey(key)).toMatchObject({ title: "Scanned" });
    });

    test("does nothing while offline", async () => {
        const onLineSpy = spyOn(navigator, "onLine", "get").mockReturnValue(false);
        cleanups.push(() => onLineSpy.mockRestore());
        const fetchSpy = stubFetch(() => {
            throw new Error("offline");
        });

        const result = await backfillWatchHistoryMetadata({
            videoKeys: [toVideoKey("kick", "offline")],
            now: NOW,
        });

        expect(result).toEqual({ attempted: 0, updated: 0, failed: 0 });
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    test("applies exponential backoff to transient failures", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        const key = toVideoKey("twitch", "flaky");
        const fetchSpy = stubFetch(() => {
            throw new Error("network down");
        });

        expect(await backfillWatchHistoryMetadata({ videoKeys: [key], now: NOW })).toEqual({
            attempted: 1,
            updated: 0,
            failed: 1,
        });
        expect(await backfillWatchHistoryMetadata({ videoKeys: [key], now: NOW })).toEqual({
            attempted: 0,
            updated: 0,
            failed: 0,
        });
        expect(
            await backfillWatchHistoryMetadata({
                videoKeys: [key],
                now: NOW + METADATA_RETRY_BASE_MS,
            }),
        ).toEqual({ attempted: 1, updated: 0, failed: 1 });
        expect(fetchSpy).toHaveBeenCalledTimes(2);

        resetMetadataRetryState();
        expect(
            await backfillWatchHistoryMetadata({
                videoKeys: [key],
                now: NOW + METADATA_RETRY_BASE_MS,
            }),
        ).toEqual({ attempted: 1, updated: 0, failed: 1 });
        expect(fetchSpy).toHaveBeenCalledTimes(3);
    });

    test("pauses a rate-limited platform without blocking other platforms", async () => {
        const youTubeKey = toVideoKey("youtube", "dQw4w9WgXcQ");
        const kickKey = toVideoKey("kick", "healthy");
        stubFetch((input) => {
            const target = input.toString();
            if (target.includes("youtube.com")) {
                return new Response("Too many requests", { status: 429 });
            }
            return kickHtml("Healthy");
        });

        const result = await backfillWatchHistoryMetadata({
            videoKeys: [youTubeKey, kickKey],
            now: NOW,
        });

        expect(result).toEqual({ attempted: 2, updated: 1, failed: 1 });
        expect(await getVideoMetadataByVideoKey(kickKey)).toMatchObject({ title: "Healthy" });

        const otherYouTubeKey = toVideoKey("youtube", "aaaaaaaaaaa");
        expect(
            await backfillWatchHistoryMetadata({
                videoKeys: [otherYouTubeKey],
                now: NOW + METADATA_RATE_LIMIT_COOLDOWN_MS - 1,
            }),
        ).toEqual({ attempted: 0, updated: 0, failed: 0 });
    });

    test("caps back-fill attempts to maxItems", async () => {
        const first = toVideoKey("kick", "max-a");
        const second = toVideoKey("kick", "max-b");
        const third = toVideoKey("kick", "max-c");
        stubFetch(() => kickHtml("Maxed"));

        const result = await backfillWatchHistoryMetadata({
            videoKeys: [first, second, third],
            maxItems: 2,
            now: NOW,
        });

        expect(result).toEqual({ attempted: 2, updated: 2, failed: 0 });
        expect(await getVideoMetadataByVideoKey(third)).toBeUndefined();
    });

    test("deduplicates concurrent back-fill fetches for the same key", async () => {
        const key = toVideoKey("twitch", "singleflight");
        let resolveFetch!: (response: Response) => void;
        const pendingResponse = new Promise<Response>((resolve) => {
            resolveFetch = resolve;
        });
        const fetchSpy = stubFetch(() => pendingResponse);

        const first = backfillWatchHistoryMetadata({ videoKeys: [key], now: NOW });
        const second = backfillWatchHistoryMetadata({ videoKeys: [key], now: NOW });

        await new Promise((resolve) => setTimeout(resolve, 25));
        resolveFetch(
            new Response(
                `<script type="application/ld+json">${JSON.stringify({
                    "@graph": [{ "@type": "VideoObject", description: "Deduped" }],
                })}</script>`,
                { status: 200 },
            ),
        );

        const [firstResult, secondResult] = await Promise.all([first, second]);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(firstResult.updated + secondResult.updated).toBe(2);
    });
});
