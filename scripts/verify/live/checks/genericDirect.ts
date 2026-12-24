import { Effect } from "effect";

import { probeContentLength } from "../../../../src/entrypoints/background/media";
import { formatSiBytes } from "../../cli/shared";
import { assertWithinTolerance, PROBE_TIMEOUT_MS } from "../helpers/compare";
import { extractPopupTitle, parsePopupFormatRows } from "../helpers/popup";
import { definePopupCheck } from "../helpers/popupCheck";
import { InconclusiveError } from "../types";

export const genericDirect = definePopupCheck({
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

        const httpBytes = await Effect.runPromise(
            probeContentLength(prepared.directVideoUrl, {
                tryHead: true,
                timeoutMs: PROBE_TIMEOUT_MS,
            }),
        );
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
});
