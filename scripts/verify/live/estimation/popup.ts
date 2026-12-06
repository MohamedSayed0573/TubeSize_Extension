import type { Page } from "@playwright/test";

import { readPageSummary } from "../../browser";
import { formatSiBytes } from "../../cli/shared";
import { RELATIVE_TOLERANCE, toSiBytes } from "../shared";
import { InconclusiveError } from "../types";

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

export async function waitForRealPopupReady(popupPage: Page, timeoutMs: number): Promise<string> {
    await popupPage.waitForFunction(
        () => {
            const root = document.getElementById("root");
            if (!root) return false;
            if (root.querySelector('[data-slot="skeleton"], .animate-spin')) return false;
            const txt = root.innerText.trim();
            return txt.length > 0;
        },
        undefined,
        { timeout: timeoutMs },
    );

    const summary = await readPageSummary(popupPage);
    if (summary.hasErrorBoundary) {
        throw new Error("Popup rendered an error boundary.");
    }

    const errorCard = await popupPage.evaluate(() => {
        const el = document.querySelector<HTMLElement>("[data-error-code]");
        if (!el) return null;
        return {
            code: el.getAttribute("data-error-code") ?? "unknown",
            text: (el.innerText || "").replaceAll(/\s+/g, " ").trim(),
        };
    });
    if (errorCard) {
        const upstreamCodes = new Set([
            "sign_in_required",
            "rate_limited",
            "geo_blocked",
            "stream_offline",
            "unavailable",
            "network_error",
        ]);
        const msg = `Popup rendered estimation error card (${errorCard.code}): ${errorCard.text}`;
        if (upstreamCodes.has(errorCard.code)) {
            throw new InconclusiveError(msg);
        }
        throw new Error(msg);
    }

    const text = await popupPage.evaluate(() => {
        const root = document.getElementById("root") ?? document.body;
        return (root?.innerText || "").trim();
    });

    if (text.includes("Size estimates unavailable")) {
        throw new Error(
            `TubeSize did not detect a video on this page ("Size estimates unavailable").`,
        );
    }
    if (text.includes("Multiple videos detected")) {
        throw new Error(
            `Popup rendered "Multiple videos detected" (play a video on the page first).`,
        );
    }
    if (/\bRetry\b/.test(text) && !SIZE_UNIT_RE.test(text)) {
        throw new Error(`Popup rendered an estimation error card: ${text.slice(0, 260)}`);
    }

    return text;
}
