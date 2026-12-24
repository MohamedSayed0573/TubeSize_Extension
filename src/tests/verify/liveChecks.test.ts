import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { defaultMaxDataMb, resolveLiveCheckNames } from "../../../scripts/verify/live";
import {
    parseYoutubeCanonicalWatchUrl,
    youtubeLive,
} from "../../../scripts/verify/live/checks/youtubeLive";
import { assertPlaylistTotals } from "../../../scripts/verify/live/checks/youtubePlaylist";
import { assertQualityMenu } from "../../../scripts/verify/live/checks/youtubeQualityMenu";
import { youtubeVod } from "../../../scripts/verify/live/checks/youtubeVod";
import { createDataMeter } from "../../../scripts/verify/live/dataMeter";
import {
    assertRowsMatchYoutubePlayer,
    PopupUpstreamError,
    type PopupFormatRow,
} from "../../../scripts/verify/live/helpers/popup";
import {
    contradictUpstreamError,
    definePopupCheck,
} from "../../../scripts/verify/live/helpers/popupCheck";
import {
    parseYoutubePlayerGroundTruth,
    type YoutubePlayerGroundTruth,
} from "../../../scripts/verify/live/helpers/youtube";
import { runParts } from "../../../scripts/verify/live/helpers/youtubeUi";
import {
    BotGateError,
    InconclusiveError,
    type LiveCheckContext,
} from "../../../scripts/verify/live/types";
import {
    parseLiveFormats,
    parseVideoFormats,
} from "../../entrypoints/background/platforms/youtube/formats";
import type { ytInitialPlayerResponse } from "../../entrypoints/background/platforms/youtube/innertube";
import { restoreFetchStubs, stubFetch } from "../fetchStub";

const ROOT = join(import.meta.dir, "../../..");

function readPlayerFixture(name: string): ytInitialPlayerResponse {
    return JSON.parse(readFileSync(join(ROOT, "src/tests/assets", name), "utf8"));
}

const vodFixture = readPlayerFixture("ytInitialPlayerResponse.json");
const liveFixture = readPlayerFixture("ytInitialPlayerResponseLive.json");

function vodTruth(): YoutubePlayerGroundTruth {
    const truth = parseYoutubePlayerGroundTruth(vodFixture);
    if (!truth) throw new Error("fixture did not parse");
    return truth;
}

// Popup rows exactly as the real extractor would size them (video + audio).
function extractorVodRows(unitScale = 1): PopupFormatRow[] {
    const { formats, audio } = parseVideoFormats(vodFixture, false);
    return formats.map((f) => ({
        resolution: f.resolution,
        label: `${f.resolution}p`,
        sizeBytes: (f.sizeBytes + (audio?.sizeBytes ?? 0)) * unitScale,
    }));
}

describe("parseYoutubePlayerGroundTruth", () => {
    test("groups VOD contentLength by nominal resolution and keeps audio separate", () => {
        const truth = vodTruth();
        expect(truth.isLive).toBe(false);
        expect(truth.videoId).toBe("I82j7AzMU80");
        expect(truth.durationSeconds).toBe(2363);
        expect([...truth.videoBytesByHeight.keys()]).toEqual([
            2160, 1440, 1080, 720, 480, 360, 240, 144,
        ]);
        expect(truth.videoBytesByHeight.get(1080)).toEqual([71_820_155, 99_019_491, 61_110_728]);
        expect(truth.audioBytes).toContain(39_775_547);
    });

    test("reports live sizes as bytes per hour from bitrate, keyed by qualityLabel", () => {
        const truth = parseYoutubePlayerGroundTruth(liveFixture);
        expect(truth?.isLive).toBe(true);
        expect(truth?.videoBytesByHeight.get(1080)).toEqual([
            (6_686_125 * 3600) / 8,
            (4_816_000 * 3600) / 8,
        ]);
        expect(truth?.audioBytes).toEqual([(144_000 * 3600) / 8]);
    });

    test("returns null for a response without videoDetails", () => {
        expect(
            parseYoutubePlayerGroundTruth({ playabilityStatus: { status: "ERROR" } }),
        ).toBeNull();
        expect(parseYoutubePlayerGroundTruth("not json")).toBeNull();
    });
});

describe("assertRowsMatchYoutubePlayer", () => {
    test("accepts every VOD tier the real extractor produces and rejects one missing its audio", () => {
        const rows = extractorVodRows();
        expect(assertRowsMatchYoutubePlayer(rows, vodTruth()).verifiedCount).toBe(8);

        const { formats } = parseVideoFormats(vodFixture, false);
        const videoOnly = formats.map((f) => ({
            resolution: f.resolution,
            label: `${f.resolution}p`,
            sizeBytes: f.sizeBytes,
        }));
        expect(() => assertRowsMatchYoutubePlayer(videoOnly, vodTruth())).toThrow(/size mismatch/);
    });

    test("accepts live tiers the real extractor produces as hourly rates", () => {
        const truth = parseYoutubePlayerGroundTruth(liveFixture)!;
        const { formats, audio } = parseLiveFormats(liveFixture, false);
        const rows = formats.map((f) => ({
            resolution: f.resolution,
            label: `${f.resolution}p`,
            sizeBytes: 0,
            isLive: true,
            rateBytesPerMin: ((f.sizePerSecondBytes + (audio?.bytesPerSecond ?? 0)) * 3600) / 60,
        }));
        expect(assertRowsMatchYoutubePlayer(rows, truth).verifiedCount).toBe(formats.length);
    });

    test("rejects binary (IEC) unit scaling", () => {
        const rows = extractorVodRows(1.024 ** 3);
        expect(() => assertRowsMatchYoutubePlayer(rows, vodTruth())).toThrow(/size mismatch/);
    });

    test("rejects a popup that lost its HD tiers but kept enough rows", () => {
        const rows = extractorVodRows().filter((row) => row.resolution <= 480);
        expect(rows).toHaveLength(4);
        expect(() => assertRowsMatchYoutubePlayer(rows, vodTruth())).toThrow(
            /missing 2160p, 1440p, 1080p, 720p; extra none/,
        );
    });

    test("rejects a tier YouTube does not offer", () => {
        const rows = [
            { resolution: 4320, label: "4320p", sizeBytes: 1_000_000_000 },
            ...extractorVodRows(),
        ];
        expect(() => assertRowsMatchYoutubePlayer(rows, vodTruth())).toThrow(/extra 4320p/);
    });
});

const playable = "YouTube's own watch page reported playabilityStatus OK";

describe("contradictUpstreamError", () => {
    test("turns an availability error into a failure when the media is provably playable", () => {
        const original = new PopupUpstreamError("unavailable", "Popup rendered error card");
        const err = contradictUpstreamError(original, playable);
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(InconclusiveError);
        expect((err as Error).message).toContain("so the extractor is broken");
    });

    test("stays inconclusive without proof", () => {
        const original = new PopupUpstreamError("stream_offline", "x");
        expect(contradictUpstreamError(original)).toBe(original);
    });

    test("keeps rate limits and network errors inconclusive despite proof", () => {
        const rateLimited = new PopupUpstreamError("rate_limited", "x");
        const network = new PopupUpstreamError("network_error", "x");
        expect(contradictUpstreamError(rateLimited, playable)).toBe(rateLimited);
        expect(contradictUpstreamError(network, playable)).toBe(network);
    });
});

async function runGated(opts: { gatedPopupCode?: string; popupError: Error }) {
    let popupOpened = false;
    const check = definePopupCheck({
        name: "gated",
        kind: "platform-vod",
        url: "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
        ...(opts.gatedPopupCode && { gatedPopupCode: opts.gatedPopupCode }),
        prepare: () => Promise.resolve({}),
        assertPopup: () => Promise.resolve({ detail: "" }),
    });
    const ctx = {
        page: { on: () => undefined, off: () => undefined },
        timeoutMs: 1,
        navigate: () => Promise.reject(new BotGateError("Blocked by upstream bot check")),
        withToolbarPopup: () => {
            popupOpened = true;
            return Promise.reject(opts.popupError);
        },
    } as unknown as LiveCheckContext;
    const error = await check.run(ctx).then(
        () => undefined,
        (err: unknown) => err,
    );
    return { error, popupOpened };
}

describe("bot-gated pages", () => {
    test("fail when the extractor cannot parse the gated page", async () => {
        const popupError = new Error("Popup rendered estimation error card (unknown)");
        const { error } = await runGated({ gatedPopupCode: "sign_in_required", popupError });
        expect(error).toBe(popupError);
        expect(error).not.toBeInstanceOf(InconclusiveError);
    });

    test("stay inconclusive when the extractor reads the sign-in gate", async () => {
        const { error } = await runGated({
            gatedPopupCode: "sign_in_required",
            popupError: new PopupUpstreamError("sign_in_required", "Sign in"),
        });
        expect(error).toBeInstanceOf(InconclusiveError);
        expect((error as Error).message).toContain("extractor still parsed the page");
    });

    test("end the check without opening the popup when no gated code is set", async () => {
        const { error, popupOpened } = await runGated({ popupError: new Error("unused") });
        expect(error).toBeInstanceOf(BotGateError);
        expect(popupOpened).toBe(false);
    });
});

function youtubeContext(watchUrl: string, playerResponse: unknown, popupText: string) {
    return {
        page: {
            on: () => undefined,
            off: () => undefined,
            url: () => watchUrl,
            waitForFunction: () =>
                Promise.resolve({ jsonValue: () => Promise.resolve(playerResponse) }),
        },
        serviceWorker: { evaluate: () => Promise.resolve([]) },
        timeoutMs: 1,
        navigate: () => Promise.resolve(),
        withToolbarPopup: () => Promise.resolve(popupText),
    } as unknown as LiveCheckContext;
}

describe("youtube-vod", () => {
    test("is inconclusive when YouTube's page has no formats but the popup found sizes", async () => {
        const { streamingData: _, ...withoutFormats } = vodFixture;
        const ctx = youtubeContext(
            "https://www.youtube.com/watch?v=I82j7AzMU80",
            withoutFormats,
            "Some video 1080p 100 MB 720p 60 MB 480p 40 MB",
        );

        const error = await youtubeVod.run(ctx).catch((err: unknown) => err);
        expect(error).toBeInstanceOf(InconclusiveError);
        expect((error as Error).message).toContain("no formats to compare");
    });
});

describe("youtube-live", () => {
    afterEach(() => restoreFetchStubs());

    test("is inconclusive when the broadcast became a VOD before the page opened", async () => {
        const watchUrl = "https://www.youtube.com/watch?v=I82j7AzMU80";
        stubFetch(() => new Response(`<link rel="canonical" href="${watchUrl}">`));
        const ctx = youtubeContext(watchUrl, vodFixture, "Some video 1080p 100 MB 720p 60 MB");

        const error = await youtubeLive.run(ctx).catch((err: unknown) => err);
        expect(error).toBeInstanceOf(InconclusiveError);
        expect((error as Error).message).toContain("Expected a live video");
    });
});

describe("parseYoutubeCanonicalWatchUrl", () => {
    test("resolves a live channel page to its current watch URL", () => {
        const html = '<link rel="canonical" href="https://www.youtube.com/watch?v=4t4AQ15yj1M">';
        expect(parseYoutubeCanonicalWatchUrl(html)).toBe(
            "https://www.youtube.com/watch?v=4t4AQ15yj1M",
        );
    });

    test("returns null when the channel is offline and the canonical is the channel", () => {
        const html =
            '<link rel="canonical" href="https://www.youtube.com/channel/UCSJ4gkVC6NrvII8umztf0Ow">';
        expect(parseYoutubeCanonicalWatchUrl(html)).toBeNull();
    });
});

describe("live check selection", () => {
    test("expands the youtube shortcut to every YouTube check, and drops duplicates", () => {
        expect(resolveLiveCheckNames(["youtube", "youtube-vod"])).toEqual({
            names: [
                "youtube-vod",
                "youtube-live",
                "youtube-quality-menu",
                "youtube-playlist",
                "youtube-hover",
            ],
            unknown: [],
        });
    });

    test("reports names that no check has", () => {
        expect(resolveLiveCheckNames(["youtube-hover", "youtub"]).unknown).toEqual(["youtub"]);
    });

    test("caps data by default only when every check is a YouTube one", () => {
        expect(defaultMaxDataMb(["youtube-hover"])).toBe(60);
        expect(defaultMaxDataMb(["youtube-hover", "generic-hls"])).toBeUndefined();
        expect(defaultMaxDataMb(undefined)).toBeUndefined();
    });
});

type Listener = (event: unknown) => void;

/** One open page whose network events the test fires by hand. */
function fakeBrowser() {
    const listeners = new Map<string, Listener>();
    const on = (name: string, listener: Listener) => listeners.set(name, listener);
    let offline = false;
    let url = "https://example.com";
    const page = {
        goto: (next: string) => {
            url = next;
            return Promise.resolve(null);
        },
    };
    const context = {
        on,
        pages: () => [page],
        newCDPSession: () => Promise.resolve({ on, send: () => Promise.resolve() }),
        setOffline: (value: boolean) => {
            offline = value;
            return Promise.resolve();
        },
    } as unknown as Parameters<typeof createDataMeter>[0];
    return {
        context,
        isOffline: () => offline,
        pageUrl: () => url,
        receive(requestId: string, encodedDataLength: number) {
            listeners.get("Network.dataReceived")?.({ requestId, encodedDataLength });
        },
        cancel(requestId: string) {
            listeners.get("Network.loadingFailed")?.({ requestId });
        },
        async finish(requestId: string, bytes: number) {
            listeners.get("Network.loadingFinished")?.({ requestId });
            const sizes = { responseBodySize: bytes, responseHeadersSize: 0 };
            listeners.get("requestfinished")?.({ sizes: () => Promise.resolve(sizes) });
            await Bun.sleep(0);
        },
    };
}

describe("createDataMeter", () => {
    test("stops a download that passes the limit before it finishes", async () => {
        const browser = fakeBrowser();
        const meter = await createDataMeter(browser.context, 1_000);
        const running = meter
            .run(() => new Promise<never>(() => undefined))
            .catch((err: unknown) => err);
        browser.receive("video", 900);
        expect(browser.isOffline()).toBe(false);
        browser.receive("video", 200);
        expect(await running).toBeInstanceOf(InconclusiveError);
        expect(browser.isOffline()).toBe(true);
        await Bun.sleep(0);
        expect(browser.pageUrl()).toBe("about:blank");

        let started = false;
        const next = await meter
            .run(() => {
                started = true;
                return Promise.resolve();
            })
            .catch((err: unknown) => err);
        expect(next).toBeInstanceOf(InconclusiveError);
        expect(started).toBe(false);
    });

    test("counts a finished download once and keeps what a cancelled one used", async () => {
        const browser = fakeBrowser();
        const meter = await createDataMeter(browser.context);
        browser.receive("page", 400);
        await browser.finish("page", 450);
        expect(meter.total()).toBe(450);
        browser.receive("video", 300);
        browser.cancel("video");
        expect(meter.total()).toBe(750);
    });

    test("stops on downloads only seen once finished, such as the extension's own", async () => {
        const browser = fakeBrowser();
        await createDataMeter(browser.context, 1_000);
        await browser.finish("background", 1_100);
        expect(browser.isOffline()).toBe(true);
    });

    test("never stops without a limit", async () => {
        const browser = fakeBrowser();
        const meter = await createDataMeter(browser.context);
        await browser.finish("page", 5_000_000_000);
        expect(await meter.run(() => Promise.resolve("done"))).toBe("done");
        expect(browser.isOffline()).toBe(false);
    });
});

// 1080p is 100 MB of video, 720p is 50 MB, and audio adds 10 MB to both.
function simpleTruth(heights: Record<number, number>): YoutubePlayerGroundTruth {
    return {
        videoId: "abc",
        isLive: false,
        playabilityStatus: "OK",
        videoBytesByHeight: new Map(
            Object.entries(heights).map(([height, bytes]) => [Number(height), [bytes]]),
        ),
        audioBytes: [10_000_000],
    };
}

describe("assertQualityMenu", () => {
    const truth = simpleTruth({ 1080: 100_000_000, 720: 50_000_000 });
    const auto = { label: "Auto", badge: "" };

    test("accepts right sizes and ignores Auto and Premium rows", () => {
        const menu = [
            { label: "1080p Premium", badge: "" },
            { label: "1080p60 HD", badge: "110 MB" },
            { label: "720p60", badge: "60 MB" },
            auto,
        ];
        expect(assertQualityMenu(menu, truth)).toBe(2);
    });

    test("fails when TubeSize added nothing to the menu", () => {
        const menu = [{ label: "1080p", badge: "" }, { label: "720p", badge: "" }, auto];
        expect(() => assertQualityMenu(menu, truth)).toThrow(/1080p, 720p, but TubeSize added no/);
    });

    test("fails when one quality lost its size or kept the previous video's", () => {
        const right = { label: "1080p", badge: "110 MB" };
        expect(() => assertQualityMenu([right, { label: "720p", badge: "" }], truth)).toThrow(
            /missing 720p/,
        );
        expect(() => assertQualityMenu([right, { label: "720p", badge: "900 MB" }], truth)).toThrow(
            /size mismatch/,
        );
    });
});

describe("assertPlaylistTotals", () => {
    const videos = [
        simpleTruth({ 1080: 100_000_000, 720: 50_000_000 }),
        simpleTruth({ 720: 70_000_000 }),
    ];

    test("sums each tier over the videos that offer it", () => {
        expect(assertPlaylistTotals("1080p 110 MB\n720p 140 MB", videos)).toBe(2);
    });

    test("rejects a missing tier, a video left out, and a tier no video has", () => {
        expect(() => assertPlaylistTotals("720p 140 MB", videos)).toThrow(/missing 1080p/);
        expect(() => assertPlaylistTotals("1080p 110 MB\n720p 60 MB", videos)).toThrow(/720p/);
        expect(() =>
            assertPlaylistTotals("2160p 900 MB\n1080p 110 MB\n720p 140 MB", videos),
        ).toThrow(/2160p/);
    });
});

describe("runParts", () => {
    const pass = { name: "search", run: () => Promise.resolve() };
    const gated = {
        name: "sidebar",
        run: () => Promise.reject(new BotGateError("asked to sign in")),
    };
    const broken = { name: "channel", run: () => Promise.reject(new Error("no preview")) };

    test("runs every part and lets a real failure outrank an inconclusive one", async () => {
        const failure = await runParts([gated, broken, pass]).catch((err: unknown) => err);
        expect(failure).toBeInstanceOf(Error);
        expect(failure).not.toBeInstanceOf(InconclusiveError);
        expect((failure as Error).message).toBe("channel: no preview | sidebar: asked to sign in");
    });

    test("is inconclusive when nothing failed but a part could not be judged", async () => {
        expect(await runParts([pass, gated]).catch((err: unknown) => err)).toBeInstanceOf(
            InconclusiveError,
        );
        expect(await runParts([pass])).toBe("search");
    });
});
