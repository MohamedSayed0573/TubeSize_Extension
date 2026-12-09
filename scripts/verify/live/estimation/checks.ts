import { probeContentLength } from "../../../../src/entrypoints/background/media";
import { formatSiBytes } from "../../cli/shared";
import { assertWithinTolerance, PROBE_TIMEOUT_MS } from "../shared";
import { InconclusiveError, type LiveCheck } from "../types";
import {
    discoverLiveTwitchGroundTruth,
    parseDashManifestGroundTruth,
    parseHlsMasterBandwidths,
    type TwitchLiveGroundTruth,
} from "./groundTruth";
import {
    defineEstimationCheck,
    type LivePrepareResult,
    type ObservedManifest,
    waitForBlobVideoLoaded,
    waitForEmbedFrame,
} from "./harness";
import { assertRateMatchesDuration, extractPopupTitle, parsePopupFormatRows } from "./popup";

let cachedTwitchTruth: TwitchLiveGroundTruth | null = null;

export const ESTIMATION_CHECKS: readonly LiveCheck[] = [
    defineEstimationCheck({
        name: "embed-twitch",
        kind: "platform-embed",
        async url() {
            cachedTwitchTruth = await discoverLiveTwitchGroundTruth();
            if (!cachedTwitchTruth) {
                throw new InconclusiveError(
                    "Could not discover a live multi-quality Twitch channel via GQL/Usher for embed-twitch",
                );
            }
            return `https://www.multitwitch.tv/${cachedTwitchTruth.channel}`;
        },
        async prepare(page, timeoutMs) {
            await waitForEmbedFrame(page, /player\.twitch\.tv\/\?/i, timeoutMs);
            await Bun.sleep(1_000);
            return {};
        },
        async assertPopup({ popupText, mediaCacheKeys }) {
            const rows = parsePopupFormatRows(popupText).filter(
                (r) => r.resolution > 0 && r.isLive && (r.rateBytesPerMin ?? 0) > 0,
            );
            if (rows.length < 2) {
                throw new Error(
                    `Expected >=2 live quality tiers for embedded Twitch player, got ${rows.length}. Popup: ${popupText.slice(0, 260)}`,
                );
            }
            if (mediaCacheKeys.some((key) => key.startsWith("twitch:"))) {
                throw new Error(
                    `Live Twitch embed estimate should not be cached: ${JSON.stringify(mediaCacheKeys)}`,
                );
            }

            const truth = cachedTwitchTruth;
            if (!truth || truth.bandwidthByResolution.size < 2) {
                throw new InconclusiveError(
                    "Missing independent Twitch Usher HLS ground truth for embedded Twitch check",
                );
            }

            let verifiedCount = 0;
            for (const row of rows) {
                const masterBw = truth.bandwidthByResolution.get(row.resolution);
                if (!masterBw) continue;
                const masterBytesPerMin = (masterBw / 8) * 60;
                const actualBytesPerMin = row.rateBytesPerMin ?? 0;
                // Popup samples live 206 segment sizes (average VBR) while master BANDWIDTH is peak;
                // allow wide VBR bounds [0.2x, 1.5x] to prove real bitrate magnitude and unit scaling.
                if (
                    actualBytesPerMin < masterBytesPerMin * 0.2 ||
                    actualBytesPerMin > masterBytesPerMin * 1.5
                ) {
                    throw new Error(
                        `Twitch ${row.label} rate ${formatSiBytes(actualBytesPerMin * 60)}/hour outside plausible VBR bounds for master BANDWIDTH ${formatSiBytes(masterBytesPerMin * 60)}/hour`,
                    );
                }
                verifiedCount++;
            }
            if (verifiedCount < 2) {
                throw new Error(
                    `Only matched ${verifiedCount} resolution(s) against Twitch Usher master playlist`,
                );
            }

            const top = rows[0]!;
            const topPerHour = formatSiBytes((top.rateBytesPerMin ?? 0) * 60);
            const title = extractPopupTitle(popupText);
            return {
                detail: `"${title}" · ${top.label} ${topPerHour}/hour (${verifiedCount} live tiers matched Twitch Usher, uncached)`,
            };
        },
    }),
    defineEstimationCheck({
        name: "generic-hls",
        kind: "hls",
        url: "https://hlsjs.video-dev.org/demo/",
        async prepare(page, timeoutMs): Promise<LivePrepareResult> {
            const videoDurationSeconds = await waitForBlobVideoLoaded(page, timeoutMs);
            await Bun.sleep(500);
            return { videoDurationSeconds };
        },
        async assertPopup({
            popupText,
            mediaCacheKeys,
            manifests,
            prepared,
        }: {
            popupText: string;
            mediaCacheKeys: string[];
            manifests: readonly ObservedManifest[];
            prepared: LivePrepareResult;
        }) {
            const rows = parsePopupFormatRows(popupText).filter((r) => r.resolution > 0);
            if (rows.length < 2) {
                throw new Error(
                    `Expected >=2 quality tiers for live HLS demo, got ${rows.length}. Popup: ${popupText.slice(0, 260)}`,
                );
            }
            if (mediaCacheKeys.some((key) => key.startsWith("generic:"))) {
                throw new Error(
                    `Generic HLS estimate should not be cached: ${JSON.stringify(mediaCacheKeys)}`,
                );
            }

            const master = manifests.find((m) => m.body.includes("#EXT-X-STREAM-INF:"));
            const duration = prepared.videoDurationSeconds;
            if (!master || !duration) {
                throw new InconclusiveError(
                    `Missing independent HLS ground truth (master=${Boolean(master)}, duration=${String(duration)})`,
                );
            }

            const bandwidthByRes = parseHlsMasterBandwidths(master.body);
            assertRateMatchesDuration(rows, duration);

            let verifiedCount = 0;
            let maxErrPct = 0;
            for (const row of rows) {
                const bw = bandwidthByRes.get(row.resolution);
                if (!bw) continue;
                const expectedBytes = (bw / 8) * duration;
                const err = assertWithinTolerance({
                    label: `HLS ${row.label}`,
                    actualBytes: row.sizeBytes,
                    expectedBytes,
                });
                if (err * 100 > maxErrPct) maxErrPct = err * 100;
                verifiedCount++;
            }
            if (verifiedCount < 2) {
                throw new Error(
                    `Only matched ${verifiedCount} resolution(s) against observed HLS master playlist`,
                );
            }

            const top = rows[0]!;
            const topExpected = ((bandwidthByRes.get(top.resolution) ?? 0) / 8) * duration;
            const title = extractPopupTitle(popupText);
            return {
                detail: `"${title}" · ${top.label} ${formatSiBytes(top.sizeBytes)} vs ${formatSiBytes(topExpected)} manifest (${verifiedCount} tiers, max ${maxErrPct.toFixed(2)}% diff)`,
            };
        },
    }),
    defineEstimationCheck({
        name: "generic-dash",
        kind: "dash",
        url: "https://reference.dashif.org/dash.js/latest/samples/dash-if-reference-player/index.html",
        async prepare(page, timeoutMs) {
            await page.waitForLoadState("load", { timeout: timeoutMs });
            const loadBtn = page.getByRole("button", { name: "Load" }).first();
            await loadBtn.waitFor({ state: "visible", timeout: timeoutMs });
            await loadBtn.click();
            let videoDurationSeconds: number | undefined;
            try {
                videoDurationSeconds = await waitForBlobVideoLoaded(
                    page,
                    Math.min(timeoutMs, 8_000),
                );
            } catch {
                await loadBtn.click();
                videoDurationSeconds = await waitForBlobVideoLoaded(page, timeoutMs);
            }
            await Bun.sleep(500);
            return { videoDurationSeconds };
        },
        async assertPopup({ popupText, manifests, prepared }) {
            const rows = parsePopupFormatRows(popupText).filter((r) => r.resolution > 0);
            if (rows.length < 2) {
                throw new Error(
                    `Expected >=2 quality tiers for live DASH demo, got ${rows.length}. Popup: ${popupText.slice(0, 260)}`,
                );
            }

            const mpd = manifests.find((m) => /<MPD\b/i.test(m.body));
            if (!mpd) {
                throw new InconclusiveError(
                    "Did not capture .mpd manifest response for ground truth",
                );
            }

            const truth = parseDashManifestGroundTruth(mpd.body);
            const duration = prepared.videoDurationSeconds ?? truth.durationSeconds;
            if (!duration) {
                throw new InconclusiveError("Could not determine DASH duration for ground truth");
            }

            assertRateMatchesDuration(rows, duration);

            let verifiedCount = 0;
            let maxErrPct = 0;
            for (const row of rows) {
                const videoBw = truth.videoBandwidthByRes.get(row.resolution);
                if (!videoBw) continue;
                const expectedBytes = ((videoBw + truth.maxAudioBandwidth) / 8) * duration;
                const err = assertWithinTolerance({
                    label: `DASH ${row.label}`,
                    actualBytes: row.sizeBytes,
                    expectedBytes,
                });
                if (err * 100 > maxErrPct) maxErrPct = err * 100;
                verifiedCount++;
            }
            if (verifiedCount < 2) {
                throw new Error(
                    `Only matched ${verifiedCount} resolution(s) against observed DASH MPD manifest`,
                );
            }

            const top = rows[0]!;
            const topExpected =
                (((truth.videoBandwidthByRes.get(top.resolution) ?? 0) + truth.maxAudioBandwidth) /
                    8) *
                duration;
            const title = extractPopupTitle(popupText);
            return {
                detail: `"${title}" · ${top.label} ${formatSiBytes(top.sizeBytes)} vs ${formatSiBytes(topExpected)} MPD (${verifiedCount} tiers, max ${maxErrPct.toFixed(2)}% diff)`,
            };
        },
    }),
    defineEstimationCheck({
        name: "generic-direct",
        kind: "direct",
        url: "https://www.w3.org/2010/05/video/mediaevents.html",
        async prepare(page, timeoutMs) {
            await page.waitForFunction(
                () => {
                    const video = document.querySelector("video");
                    if (!video) return false;
                    return Boolean(
                        video.getAttribute("src") ||
                        video.currentSrc ||
                        video.querySelector("source[src]"),
                    );
                },
                undefined,
                { timeout: timeoutMs },
            );
            await Bun.sleep(500);
            const directVideoUrl = await page.evaluate(() => {
                const video = document.querySelector("video");
                if (!video) return undefined;
                const raw =
                    video.currentSrc ||
                    video.getAttribute("src") ||
                    video.querySelector("source[src]")?.getAttribute("src");
                return raw ? new URL(raw, document.baseURI).href : undefined;
            });
            return { directVideoUrl };
        },
        async assertPopup({ popupText, prepared }) {
            const rows = parsePopupFormatRows(popupText);
            if (rows.length === 0) {
                throw new Error(
                    `Expected direct video format row with SI size, got: ${popupText.slice(0, 260)}`,
                );
            }
            if (!prepared.directVideoUrl) {
                throw new InconclusiveError(
                    "Could not read direct <video> source URL for independent Content-Length probe",
                );
            }

            const httpBytes = await probeContentLength(prepared.directVideoUrl, {
                tryHead: true,
                timeoutMs: PROBE_TIMEOUT_MS,
            });
            if (httpBytes === undefined) {
                throw new InconclusiveError(
                    `Independent HTTP HEAD/Range probe returned no Content-Length for ${prepared.directVideoUrl}`,
                );
            }

            const row = rows[0]!;
            const err = assertWithinTolerance({
                label: `Direct ${row.label}`,
                actualBytes: row.sizeBytes,
                expectedBytes: httpBytes,
            });
            const title = extractPopupTitle(popupText);
            return {
                detail: `"${title}" · ${row.label} ${formatSiBytes(row.sizeBytes)} vs ${formatSiBytes(httpBytes)} HTTP Content-Length (${(err * 100).toFixed(2)}% diff)`,
            };
        },
    }),
];

export function createCustomUrlCheck(url: string): LiveCheck {
    return defineEstimationCheck({
        name: "custom-url",
        kind: "custom",
        url,
        async prepare(page) {
            await Bun.sleep(3_000);
            const info = await page.evaluate(() => {
                const video = document.querySelector("video");
                if (!video) return {};
                const raw =
                    video.currentSrc ||
                    video.getAttribute("src") ||
                    video.querySelector("source[src]")?.getAttribute("src");
                const directVideoUrl =
                    raw && !raw.startsWith("blob:")
                        ? new URL(raw, document.baseURI).href
                        : undefined;
                const videoDurationSeconds =
                    Number.isFinite(video.duration) && video.duration > 0
                        ? video.duration
                        : undefined;
                return { directVideoUrl, videoDurationSeconds };
            });
            return info;
        },
        async assertPopup({ popupText, prepared }) {
            const rows = parsePopupFormatRows(popupText);
            if (rows.length === 0) {
                throw new Error(
                    `Popup settled without any SI size or rate: ${popupText.slice(0, 260)}`,
                );
            }
            const title = extractPopupTitle(popupText);
            const top = rows[0]!;
            if (top.isLive) {
                const perHour = formatSiBytes((top.rateBytesPerMin ?? 0) * 60);
                return {
                    detail: `"${title}" · ${top.label} ${perHour}/hour (${rows.length} format(s))`,
                };
            }
            if (prepared.videoDurationSeconds) {
                assertRateMatchesDuration(rows, prepared.videoDurationSeconds);
            }
            if (prepared.directVideoUrl && rows.length === 1) {
                const httpBytes = await probeContentLength(prepared.directVideoUrl, {
                    tryHead: true,
                    timeoutMs: PROBE_TIMEOUT_MS,
                });
                if (httpBytes !== undefined) {
                    const err = assertWithinTolerance({
                        label: `Direct ${top.label}`,
                        actualBytes: top.sizeBytes,
                        expectedBytes: httpBytes,
                    });
                    return {
                        detail: `"${title}" · ${top.label} ${formatSiBytes(top.sizeBytes)} vs ${formatSiBytes(httpBytes)} HTTP Content-Length (${(err * 100).toFixed(2)}% diff)`,
                    };
                }
            }
            return {
                detail: `"${title}" · ${top.label} ${formatSiBytes(top.sizeBytes)} (${rows.length} format(s))`,
            };
        },
    });
}
