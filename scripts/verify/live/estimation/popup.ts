import type { Page } from "@playwright/test";

import { inspectUiReadiness, waitForSettle } from "../../browser";
import { formatSiBytes } from "../../cli/shared";
import { assertWithinTolerance, RELATIVE_TOLERANCE, toSiBytes } from "../shared";
import { InconclusiveError } from "../types";
import type { LiveHlsGroundTruth, YoutubePlayerGroundTruth } from "./groundTruth";

export interface PopupFormatRow {
    resolution: number; // 0 for generic "Video"
    label: string;
    sizeBytes: number;
    rateBytesPerMin?: number;
    isLive?: boolean;
}

const SIZE_UNIT_RE = /\b(\d+(?:\.\d+)?)\s*(B|KB|MB|GB|TB)(?:\/(hour|min))?\b/;
const FORMAT_ROW_RE =
    /\b(?:(\d{3,4})p(?:\s+Current)?|(Video))\s+(\d+(?:\.\d+)?)\s*(B|KB|MB|GB|TB)(?:\/(hour|min))?(?:\s+(\d+(?:\.\d+)?)\s*(B|KB|MB|GB|TB)\/(min|hour))?/g;

export function parsePopupFormatRows(text: string): PopupFormatRow[] {
    const flat = text.replaceAll(/\s+/g, " ").trim();
    const rows: PopupFormatRow[] = [];
    for (const match of flat.matchAll(FORMAT_ROW_RE)) {
        const resStr = match[1];
        const videoLabel = match[2];
        const sizeVal = Number(match[3]);
        const sizeUnit = match[4] ?? "B";
        const primaryRateUnit = match[5];
        if (!Number.isFinite(sizeVal) || sizeVal <= 0) continue;

        const primaryBytes = toSiBytes(sizeVal, sizeUnit);
        let rateBytesPerMin: number | undefined;
        if (match[6] && match[7] && match[8]) {
            const rateVal = Number(match[6]);
            const rateBytes = toSiBytes(rateVal, match[7]);
            rateBytesPerMin = match[8] === "hour" ? rateBytes / 60 : rateBytes;
        } else if (primaryRateUnit) {
            rateBytesPerMin = primaryRateUnit === "hour" ? primaryBytes / 60 : primaryBytes;
        }

        const resolution = resStr ? Number(resStr) : 0;
        const isLive = Boolean(primaryRateUnit);
        rows.push({
            resolution,
            label: resStr ? `${resStr}p` : (videoLabel ?? "Video"),
            sizeBytes: isLive ? 0 : primaryBytes,
            ...(rateBytesPerMin !== undefined && { rateBytesPerMin }),
            ...(isLive && { isLive: true }),
        });
    }
    return rows;
}

export function extractPopupTitle(text: string): string {
    return (
        text
            .split("\n")
            .map((line) => line.trim())
            .find((line) => line.length > 0)
            ?.slice(0, 60) ?? ""
    );
}

export function assertRateMatchesDuration(
    rows: readonly PopupFormatRow[],
    durationSeconds: number,
): void {
    if (!(durationSeconds > 0)) return;
    const durationMinutes = durationSeconds / 60;
    for (const row of rows) {
        if (row.rateBytesPerMin === undefined) continue;
        const expectedRate = row.sizeBytes / durationMinutes;
        const diff = Math.abs(row.rateBytesPerMin - expectedRate);
        const relError = expectedRate > 0 ? diff / expectedRate : 0;
        if (diff > 5_000 && relError > RELATIVE_TOLERANCE) {
            throw new Error(
                `${row.label} rate mismatch: popup showed ${formatSiBytes(row.rateBytesPerMin)}/min, expected ${formatSiBytes(expectedRate)}/min from ${formatSiBytes(row.sizeBytes)} / ${durationMinutes.toFixed(2)}m`,
            );
        }
    }
}

const UPSTREAM_ERROR_CODES = new Set([
    "sign_in_required",
    "rate_limited",
    "geo_blocked",
    "stream_offline",
    "unavailable",
    "network_error",
]);

// Codes that claim the media cannot be played. Independent proof that it can
// turns them into extractor failures; rate limits and network errors stay
// inconclusive either way.
const AVAILABILITY_ERROR_CODES = new Set([
    "sign_in_required",
    "geo_blocked",
    "stream_offline",
    "unavailable",
]);

/** The popup showed an error card whose code blames the upstream site. */
export class PopupUpstreamError extends InconclusiveError {
    readonly code: string;

    constructor(code: string, message: string) {
        super(message);
        this.name = "PopupUpstreamError";
        this.code = code;
    }

    get claimsUnavailable(): boolean {
        return AVAILABILITY_ERROR_CODES.has(this.code);
    }
}

function tierList(tiers: readonly number[]): string {
    return tiers.map((tier) => `${tier}p`).join(", ") || "none";
}

function assertSameTiers(
    rows: readonly PopupFormatRow[],
    expected: Iterable<number>,
    platform: string,
): void {
    const listed = new Set(rows.map((row) => row.resolution));
    const offered = new Set(expected);
    const missing = [...offered].filter((tier) => !listed.has(tier));
    const extra = [...listed].filter((tier) => !offered.has(tier));
    if (missing.length === 0 && extra.length === 0) return;
    throw new Error(
        `Popup tiers differ from ${platform}'s own: missing ${tierList(missing)}; extra ${tierList(extra)} (popup listed ${tierList([...listed])})`,
    );
}

/**
 * Twitch and Kick popups sample live segment sizes (average VBR) while master
 * BANDWIDTH is a peak, so each rate must land in [0.2x, 1.5x] of its tier. That
 * still proves real bitrate magnitude and unit scaling. Returns matched tiers.
 */
export function assertLiveRatesMatchMaster(
    rows: readonly PopupFormatRow[],
    truth: LiveHlsGroundTruth,
    platform: string,
): number {
    assertSameTiers(rows, truth.bandwidthByResolution.keys(), platform);
    let verifiedCount = 0;
    for (const row of rows) {
        const masterBw = truth.bandwidthByResolution.get(row.resolution);
        if (!masterBw) continue;
        const masterBytesPerMin = (masterBw / 8) * 60;
        const actualBytesPerMin = row.rateBytesPerMin ?? 0;
        if (
            actualBytesPerMin < masterBytesPerMin * 0.2 ||
            actualBytesPerMin > masterBytesPerMin * 1.5
        ) {
            throw new Error(
                `${platform} ${row.label} rate ${formatSiBytes(actualBytesPerMin * 60)}/hour outside plausible VBR bounds for master BANDWIDTH ${formatSiBytes(masterBytesPerMin * 60)}/hour`,
            );
        }
        verifiedCount++;
    }
    return verifiedCount;
}

/**
 * Each popup row must equal one of YouTube's own formats at that nominal
 * resolution plus one audio track, because the default popup view always counts
 * audio. Matching any codec keeps the check independent of the extension's codec
 * preference. VOD rows compare total bytes, live rows bytes per hour.
 */
export function assertRowsMatchYoutubePlayer(
    rows: readonly PopupFormatRow[],
    truth: YoutubePlayerGroundTruth,
): { verifiedCount: number; maxErrPct: number } {
    assertSameTiers(rows, truth.videoBytesByHeight.keys(), "YouTube");
    const audioOptions = truth.audioBytes.length > 0 ? truth.audioBytes : [0];
    let maxErrPct = 0;
    for (const row of rows) {
        const videoSizes = truth.videoBytesByHeight.get(row.resolution);
        if (!videoSizes) continue;
        const actualBytes = truth.isLive ? (row.rateBytesPerMin ?? 0) * 60 : row.sizeBytes;
        const candidates = videoSizes.flatMap((video) => audioOptions.map((a) => video + a));
        const nearest = candidates.reduce((best, c) =>
            Math.abs(c - actualBytes) < Math.abs(best - actualBytes) ? c : best,
        );
        const err = assertWithinTolerance({
            label: `YouTube ${row.label}${truth.isLive ? " hourly" : ""}`,
            actualBytes,
            expectedBytes: nearest,
        });
        maxErrPct = Math.max(maxErrPct, err * 100);
    }
    return { verifiedCount: rows.length, maxErrPct };
}

export async function waitForRealPopupReady(popupPage: Page, timeoutMs: number): Promise<string> {
    const settled = await waitForSettle(popupPage, { timeoutMs, settleDelayMs: 0 });
    if (!settled) {
        throw new Error(`Timed out waiting for popup to settle after ${timeoutMs}ms.`);
    }

    const state = await popupPage.evaluate(inspectUiReadiness);
    if (state.hasErrorBoundary) {
        throw new Error("Popup rendered an error boundary.");
    }

    if (state.popupState === "error" && state.errorCode) {
        const errorText = await popupPage.evaluate(() => {
            const el = document.querySelector<HTMLElement>("[data-error-code]");
            return (el?.innerText || "").replaceAll(/\s+/g, " ").trim();
        });
        const msg = `Popup rendered estimation error card (${state.errorCode}): ${errorText}`;
        if (UPSTREAM_ERROR_CODES.has(state.errorCode)) {
            throw new PopupUpstreamError(state.errorCode, msg);
        }
        throw new Error(msg);
    }

    if (state.popupState === "no-video") {
        throw new Error("TubeSize did not detect a video on this page (no-video state).");
    }

    const text = await popupPage.evaluate(() => {
        const root = document.getElementById("root") ?? document.body;
        return (root?.innerText || "").trim();
    });

    if (/\bRetry\b/.test(text) && !SIZE_UNIT_RE.test(text)) {
        throw new Error(`Popup rendered an estimation error card: ${text.slice(0, 260)}`);
    }

    return text;
}
