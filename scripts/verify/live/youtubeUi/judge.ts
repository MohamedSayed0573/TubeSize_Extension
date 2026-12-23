import { type YoutubePlayerGroundTruth } from "../estimation/groundTruth";
import { assertRowsMatchYoutubePlayer, parsePopupFormatRows } from "../estimation/popup";
import { RELATIVE_TOLERANCE } from "../shared";
import { InconclusiveError } from "../types";

/** One row of YouTube's own quality menu and the size TubeSize added to it. */
export interface QualityMenuRow {
    label: string;
    badge: string;
}

const TIER_LABEL_RE = /^\s*(\d{3,4})p/;

/** Returns how many tiers carry the right size. */
export function assertQualityMenu(
    menu: readonly QualityMenuRow[],
    truth: YoutubePlayerGroundTruth,
): number {
    const tiers = menu.flatMap(({ label, badge }) => {
        const height = Number(TIER_LABEL_RE.exec(label)?.[1] ?? 0);
        return height > 0 && !/premium/i.test(label) ? [{ height, badge }] : [];
    });
    const heights = new Set(tiers.map((tier) => tier.height));
    if (!tiers.some((tier) => tier.badge)) {
        throw new Error(
            `YouTube's quality menu opened with ${[...heights].map((h) => `${h}p`).join(", ") || "no qualities"}, but TubeSize added no sizes to it (selectors: src/entrypoints/content/qualityMenuInjector.ts)`,
        );
    }
    const rows = tiers.flatMap(({ height, badge }) => parsePopupFormatRows(`${height}p ${badge}`));
    // The player may offer fewer tiers than the page lists.
    const offered = [...truth.videoBytesByHeight].filter(([height]) => heights.has(height));
    return assertRowsMatchYoutubePlayer(rows, { ...truth, videoBytesByHeight: new Map(offered) })
        .verifiedCount;
}

/**
 * Each playlist tier must lie between the smallest and largest total YouTube's
 * own formats allow, summed over the videos that offer the tier.
 */
export function assertPlaylistTotals(
    cardText: string,
    videos: readonly YoutubePlayerGroundTruth[],
): number {
    const rows = parsePopupFormatRows(cardText);
    const shown = new Set(rows.map((row) => row.resolution));
    const missing = new Set(videos.flatMap((video) => [...video.videoBytesByHeight.keys()]));
    for (const height of shown) missing.delete(height);
    if (missing.size > 0) {
        throw new Error(
            `The playlist card is missing ${[...missing].map((h) => `${h}p`).join(", ")} (card: ${cardText.slice(0, 260)})`,
        );
    }
    for (const row of rows) {
        let min = 0;
        let max = 0;
        for (const video of videos) {
            const sizes = video.videoBytesByHeight.get(row.resolution);
            if (!sizes) continue;
            const audio = video.audioBytes.length > 0 ? video.audioBytes : [0];
            min += Math.min(...sizes) + Math.min(...audio);
            max += Math.max(...sizes) + Math.max(...audio);
        }
        if (
            row.sizeBytes < min * (1 - RELATIVE_TOLERANCE) ||
            row.sizeBytes > max * (1 + RELATIVE_TOLERANCE)
        ) {
            throw new Error(
                `The playlist card shows ${row.label} as ${row.sizeBytes} bytes, but its videos add up to ${min}-${max}`,
            );
        }
    }
    return rows.length;
}

/** Runs every part so one failure does not hide the others, then reports them together. */
export async function runParts(
    parts: ReadonlyArray<{ name: string; run: () => Promise<void> }>,
): Promise<string> {
    const failures: string[] = [];
    const inconclusive: string[] = [];
    for (const part of parts) {
        try {
            await part.run();
        } catch (err) {
            const message = `${part.name}: ${err instanceof Error ? err.message : String(err)}`;
            (err instanceof InconclusiveError ? inconclusive : failures).push(message);
        }
    }
    const problems = [...failures, ...inconclusive].join(" | ");
    if (failures.length > 0) throw new Error(problems);
    if (inconclusive.length > 0) throw new InconclusiveError(problems);
    return parts.map((part) => part.name).join(", ");
}
