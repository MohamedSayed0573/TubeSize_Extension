import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { formatLiveReportMarkdown, isLiveCheckName } from "../../../scripts/verify/live";
import {
    discoverLiveKickGroundTruth,
    parseYoutubeCanonicalWatchUrl,
    parseYoutubePlayerGroundTruth,
    type YoutubePlayerGroundTruth,
} from "../../../scripts/verify/live/estimation/groundTruth";
import {
    contradictUpstreamError,
    defineEstimationCheck,
} from "../../../scripts/verify/live/estimation/harness";
import { PLATFORM_CHECKS } from "../../../scripts/verify/live/estimation/platforms";
import {
    assertLiveRatesMatchMaster,
    assertRowsMatchYoutubePlayer,
    PopupUpstreamError,
    type PopupFormatRow,
} from "../../../scripts/verify/live/estimation/popup";
import {
    BotGateError,
    InconclusiveError,
    type LiveCheckContext,
    type LiveReport,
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

afterEach(() => restoreFetchStubs());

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

function rateRow(resolution: number, bitsPerSecond: number): PopupFormatRow {
    return {
        resolution,
        label: `${resolution}p`,
        sizeBytes: 0,
        isLive: true,
        rateBytesPerMin: (bitsPerSecond / 8) * 60,
    };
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

describe("assertLiveRatesMatchMaster", () => {
    const truth = {
        channel: "somechannel",
        bandwidthByResolution: new Map([
            [1080, 6_000_000],
            [720, 3_000_000],
        ]),
    };
    test("counts tiers whose sampled rate is within VBR bounds of master BANDWIDTH", () => {
        const rows = [rateRow(1080, 5_000_000), rateRow(720, 2_000_000)];
        expect(assertLiveRatesMatchMaster(rows, truth, "Kick")).toBe(2);
    });

    test("rejects a rate off by a unit factor", () => {
        const rows = [rateRow(1080, 5_000_000 * 8), rateRow(720, 2_000_000)];
        expect(() => assertLiveRatesMatchMaster(rows, truth, "Kick")).toThrow(
            /Kick 1080p rate .* outside plausible VBR bounds/,
        );
    });

    test("rejects a popup that dropped a tier the playlist lists", () => {
        expect(() =>
            assertLiveRatesMatchMaster([rateRow(720, 2_000_000)], truth, "Twitch"),
        ).toThrow(/missing 1080p; extra none/);
    });

    test("rejects a popup tier the playlist does not list", () => {
        const rows = [rateRow(1080, 5_000_000), rateRow(720, 2_000_000), rateRow(160, 1)];
        expect(() => assertLiveRatesMatchMaster(rows, truth, "Kick")).toThrow(
            /missing none; extra 160p/,
        );
    });
});

const playable = () => Promise.resolve("Kick's master playlist still lists 5 live tiers");
const ended = () => Promise.resolve(undefined);
const unreachable = () => Promise.reject(new Error("timed out"));

describe("contradictUpstreamError", () => {
    test("turns an availability error into a failure when the media is provably live", async () => {
        const original = new PopupUpstreamError("stream_offline", "Popup rendered error card");
        const err = await contradictUpstreamError(original, playable);
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(InconclusiveError);
        expect((err as Error).message).toContain("so the extractor is broken");
    });

    test("stays inconclusive when the stream ended or cannot be re-checked", async () => {
        const original = new PopupUpstreamError("stream_offline", "x");
        expect(await contradictUpstreamError(original, ended)).toBe(original);
        expect(await contradictUpstreamError(original, unreachable)).toBe(original);
        expect(await contradictUpstreamError(original, undefined)).toBe(original);
    });

    test("keeps rate limits and network errors inconclusive despite proof", async () => {
        const rateLimited = new PopupUpstreamError("rate_limited", "x");
        const network = new PopupUpstreamError("network_error", "x");
        expect(await contradictUpstreamError(rateLimited, playable)).toBe(rateLimited);
        expect(await contradictUpstreamError(network, playable)).toBe(network);
    });
});

async function runGated(opts: { gatedPopupCode?: string; popupError: Error }) {
    let popupOpened = false;
    const check = defineEstimationCheck({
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

describe("discoverLiveKickGroundTruth", () => {
    const listing = {
        data: {
            livestreams: [{ channel: { slug: "brokenchannel" } }, { channel: { slug: "Westcol" } }],
        },
    };
    const master = [
        "#EXTM3U",
        '#EXT-X-STREAM-INF:BANDWIDTH=9019780,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2"',
        "1080p60/index.m3u8",
        '#EXT-X-STREAM-INF:BANDWIDTH=3422999,RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a.40.2"',
        "720p60/index.m3u8",
    ].join("\n");

    test("reads the master playlist through the channel API, skipping channels that fail", async () => {
        const requested: string[] = [];
        stubFetch((input) => {
            const url = String(input);
            requested.push(url);
            if (url.startsWith("https://web.kick.com/api/v1/livestreams")) {
                return Response.json(listing);
            }
            if (url === "https://kick.com/api/v2/channels/brokenchannel") {
                return new Response("Forbidden", { status: 403 });
            }
            if (url === "https://kick.com/api/v2/channels/westcol") {
                return Response.json({ playback_url: "https://ivs.example/westcol.m3u8?token=t" });
            }
            if (url === "https://ivs.example/westcol.m3u8?token=t") return new Response(master);
            throw new Error(`unexpected fetch ${url}`);
        });

        const truth = await discoverLiveKickGroundTruth();
        expect(truth?.channel).toBe("westcol");
        expect([...(truth?.bandwidthByResolution ?? [])]).toEqual([
            [1080, 9_019_780],
            [720, 3_422_999],
        ]);
        expect(requested).toHaveLength(4);
    });

    test("returns null when the listing is unavailable or changes shape", async () => {
        stubFetch(() => new Response("blocked", { status: 403 }));
        expect(await discoverLiveKickGroundTruth()).toBeNull();
        stubFetch(() => Response.json({ data: { streams: [] } }));
        expect(await discoverLiveKickGroundTruth()).toBeNull();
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

describe("formatLiveReportMarkdown", () => {
    test("renders one escaped table row per check and explains inconclusive runs", () => {
        const report: LiveReport = {
            status: "inconclusive",
            extId: "ext",
            totalDurationMs: 12_345,
            issues: [],
            checks: [
                {
                    name: "youtube-vod",
                    kind: "platform-vod",
                    url: "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
                    status: "passed",
                    durationMs: 6_800,
                    detail: '"Big | Bunny" · 2160p 1.48 GB',
                    issues: [],
                },
                {
                    name: "kick-live",
                    kind: "platform-live",
                    url: "",
                    status: "inconclusive",
                    durationMs: 10_000,
                    detail: "",
                    error: "Kick channel discovery failed:\nThe operation timed out.",
                    issues: [],
                },
            ],
        };
        const md = formatLiveReportMarkdown(report);
        expect(md).toContain("## TubeSize live checks: ⚠️ inconclusive");
        expect(md).toContain(
            '| `youtube-vod` | ✅ passed | 6.8s | `"Big \\| Bunny" · 2160p 1.48 GB` | <https://www.youtube.com/watch?v=aqz-KE-bpKQ> |',
        );
        expect(md).toContain(
            "| `kick-live` | ⚠️ inconclusive | 10.0s | `Kick channel discovery failed: The operation timed out.` |  |",
        );
        expect(md).toContain("It is not a failure.");
    });

    test("keeps a hostile stream title inside one code span", () => {
        const title = 'x` <img src="https://evil.example/p"> [fix](https://evil.example) \\| `y';
        const md = formatLiveReportMarkdown({
            status: "passed",
            extId: "ext",
            totalDurationMs: 1,
            issues: [],
            checks: [
                {
                    name: "twitch-live",
                    kind: "platform-live",
                    url: "https://www.twitch.tv/somechannel",
                    status: "passed",
                    durationMs: 1,
                    detail: title,
                    issues: [],
                },
            ],
        });
        const row = md.split("\n").find((line) => line.includes("evil.example")) ?? "";
        // Only the check name and the result are code spans.
        expect(row.split("`")).toHaveLength(5);
        expect(row).toContain(
            `\`x' <img src="https://evil.example/p"> [fix](https://evil.example) /\\| 'y\``,
        );
    });
});

describe("live canary workflow", () => {
    test("runs exactly the registered platform checks", () => {
        const workflow = readFileSync(join(ROOT, ".github/workflows/live-canary.yml"), "utf8");
        const listed = /PLATFORM_CHECKS: (.+)/.exec(workflow)?.[1]?.trim().split(/\s+/) ?? [];
        const registered = PLATFORM_CHECKS.map((check) => check.name);

        expect(listed.toSorted()).toEqual(registered.toSorted());
        expect(listed.filter((name) => !isLiveCheckName(name))).toEqual([]);
    });
});
