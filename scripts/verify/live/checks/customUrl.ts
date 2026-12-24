import { Effect } from "effect";

import { probeContentLength } from "../../../../src/entrypoints/background/media";
import { formatSiBytes } from "../../cli/shared";
import { assertWithinTolerance, PROBE_TIMEOUT_MS } from "../helpers/compare";
import {
    assertRateMatchesDuration,
    extractPopupTitle,
    parsePopupFormatRows,
} from "../helpers/popup";
import { definePopupCheck } from "../helpers/popupCheck";
import { type LiveCheck } from "../types";

export function createCustomUrlCheck(url: string): LiveCheck {
    return definePopupCheck({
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
                const httpBytes = await Effect.runPromise(
                    probeContentLength(prepared.directVideoUrl, {
                        tryHead: true,
                        timeoutMs: PROBE_TIMEOUT_MS,
                    }),
                );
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
