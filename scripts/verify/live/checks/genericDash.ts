import { formatSiBytes } from "../../cli/shared";
import { assertWithinTolerance } from "../helpers/compare";
import { parseDashManifestGroundTruth } from "../helpers/manifests";
import {
    assertRateMatchesDuration,
    extractPopupTitle,
    parsePopupFormatRows,
} from "../helpers/popup";
import { definePopupCheck, waitForBlobVideoLoaded } from "../helpers/popupCheck";
import { InconclusiveError } from "../types";

export const genericDash = definePopupCheck({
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
            videoDurationSeconds = await waitForBlobVideoLoaded(page, Math.min(timeoutMs, 8_000));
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
            throw new InconclusiveError("Did not capture .mpd manifest response for ground truth");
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
            (((truth.videoBandwidthByRes.get(top.resolution) ?? 0) + truth.maxAudioBandwidth) / 8) *
            duration;
        const title = extractPopupTitle(popupText);
        return {
            detail: `"${title}" · ${top.label} ${formatSiBytes(top.sizeBytes)} vs ${formatSiBytes(topExpected)} MPD (${verifiedCount} tiers, max ${maxErrPct.toFixed(2)}% diff)`,
        };
    },
});
