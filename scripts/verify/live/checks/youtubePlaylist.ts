import type { Worker } from "@playwright/test";

import { RELATIVE_TOLERANCE } from "../helpers/compare";
import { parsePopupFormatRows } from "../helpers/popup";
import { BLOCK_YOUTUBE_VIDEO_ARGS, type YoutubePlayerGroundTruth } from "../helpers/youtube";
import { isShown, requireTruth, videoIdOf } from "../helpers/youtubeUi";
import { InconclusiveError, type LiveCheck } from "../types";

const PLAYLIST_TIMEOUT_MS = 45_000;
const YOUTUBE_PLAYLIST_ID = "PLa1F2ddGya_8Geu0rJ4y4dVCc9jZxS2IB"; // Blender HQ, 3 videos
const YOUTUBE_PLAYLIST_URL = `https://www.youtube.com/playlist?list=${YOUTUBE_PLAYLIST_ID}`;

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

async function readPlaylistManifestIds(serviceWorker: Worker): Promise<string[]> {
    return await serviceWorker.evaluate(async (key) => {
        const stored = (await chrome.storage.local.get(key)) as Record<
            string,
            { data?: { items?: { videoId: string }[] } } | undefined
        >;
        return (stored[key]?.data?.items ?? []).map((item) => item.videoId);
    }, `youtube:playlist:${YOUTUBE_PLAYLIST_ID}`);
}

export const youtubePlaylist: LiveCheck = {
    name: "youtube-playlist",
    kind: "page-ui",
    url: YOUTUBE_PLAYLIST_URL,
    extraArgs: BLOCK_YOUTUBE_VIDEO_ARGS,
    async run({ page, navigate, timeoutMs, serviceWorker }) {
        await navigate(YOUTUBE_PLAYLIST_URL);
        const card = page.locator("#TubeSize-Playlist-Host .card");
        if (!(await isShown(card))) {
            throw new Error(
                "The playlist card never appeared (selectors: src/entrypoints/content/playlistSummary/youtubePlaylistAnchor.ts)",
            );
        }

        const listedHrefs = await page
            .locator(`a[href*="/watch?v="][href*="list=${YOUTUBE_PLAYLIST_ID}"]`)
            .evaluateAll((links) => links.map((link) => link.getAttribute("href")));
        const listed = [...new Set(listedHrefs.map(videoIdOf))];
        if (listed.length === 0) {
            throw new InconclusiveError(`YouTube listed no videos on ${YOUTUBE_PLAYLIST_URL}`);
        }

        await card.getByRole("button", { name: "Estimate playlist size" }).click();
        const error = card.getByRole("alert");
        if (!(await isShown(card.locator(".tier").or(error), PLAYLIST_TIMEOUT_MS))) {
            throw new Error("The playlist card never finished estimating");
        }
        if (await error.isVisible()) {
            const message = (await error.innerText()).replaceAll(/\s+/g, " ");
            const isUpstream = /sign in required|too many requests|connection issue/i.test(message);
            throw new (isUpstream ? InconclusiveError : Error)(
                `The playlist card appeared, but estimating failed: ${message}`,
            );
        }
        // Skips the "2/3 videos" label that sits between a tier's name and its size.
        const cardText = await card
            .locator(".tier")
            .evaluateAll((tiers) =>
                tiers
                    .map((tier) =>
                        [".res", ".size"]
                            .map((part) => tier.querySelector(part)?.textContent ?? "")
                            .join(" "),
                    )
                    .join("\n"),
            );

        const found = await readPlaylistManifestIds(serviceWorker);
        if (found.toSorted().join() !== listed.toSorted().join()) {
            throw new Error(
                `YouTube lists ${listed.length} videos (${listed.join(", ")}), but TubeSize found ${found.length} (${found.join(", ")})`,
            );
        }

        const videos: YoutubePlayerGroundTruth[] = [];
        for (const id of listed) {
            await navigate(`https://www.youtube.com/watch?v=${id}`);
            videos.push(await requireTruth(page, timeoutMs));
        }
        const tiers = assertPlaylistTotals(cardText, videos);
        return {
            detail: `Card shown, ${found.length} of ${listed.length} videos counted, ${tiers} totals match`,
            url: YOUTUBE_PLAYLIST_URL,
        };
    },
};
