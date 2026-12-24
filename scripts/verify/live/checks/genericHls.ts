import { formatSiBytes } from "../../cli/shared";
import { assertWithinTolerance } from "../helpers/compare";
import { parseHlsMasterBandwidths } from "../helpers/manifests";
import {
    assertRateMatchesDuration,
    extractPopupTitle,
    parsePopupFormatRows,
} from "../helpers/popup";
import {
    definePopupCheck,
    type LivePrepareResult,
    type ObservedManifest,
    waitForBlobVideoLoaded,
} from "../helpers/popupCheck";
import { InconclusiveError } from "../types";

export const genericHls = definePopupCheck({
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
});
