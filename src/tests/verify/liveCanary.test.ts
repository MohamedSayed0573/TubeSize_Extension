import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { formatLiveReportMarkdown, isLiveCheckName } from "../../../scripts/verify/live";
import {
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

describe("youtube-live", () => {
    afterEach(() => restoreFetchStubs());

    test("is inconclusive when the broadcast became a VOD before the page opened", async () => {
        const watchUrl = "https://www.youtube.com/watch?v=I82j7AzMU80";
        stubFetch(() => new Response(`<link rel="canonical" href="${watchUrl}">`));
        const check = PLATFORM_CHECKS.find(({ name }) => name === "youtube-live")!;
        const ctx = {
            page: {
                on: () => undefined,
                off: () => undefined,
                url: () => watchUrl,
                waitForFunction: () =>
                    Promise.resolve({ jsonValue: () => Promise.resolve(vodFixture) }),
            },
            serviceWorker: { evaluate: () => Promise.resolve([]) },
            timeoutMs: 1,
            navigate: () => Promise.resolve(),
            withToolbarPopup: () => Promise.resolve("Some video 1080p 100 MB 720p 60 MB"),
        } as unknown as LiveCheckContext;

        const error = await check.run(ctx).catch((err: unknown) => err);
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
                    name: "youtube-live",
                    kind: "platform-live",
                    url: "",
                    status: "inconclusive",
                    durationMs: 10_000,
                    detail: "",
                    error: "Could not resolve a broadcast:\nThe operation timed out.",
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
            "| `youtube-live` | ⚠️ inconclusive | 10.0s | `Could not resolve a broadcast: The operation timed out.` |  |",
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
                    name: "youtube-live",
                    kind: "platform-live",
                    url: "https://www.youtube.com/watch?v=4t4AQ15yj1M",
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
