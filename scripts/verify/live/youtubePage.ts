import type { Page } from "@playwright/test";

import {
    parseYoutubePlayerGroundTruth,
    type YoutubePlayerGroundTruth,
} from "./estimation/groundTruth";

export const YOUTUBE_VOD_URL = "https://www.youtube.com/watch?v=aqz-KE-bpKQ"; // Big Buck Bunny, Blender Foundation

/**
 * Makes YouTube's video hosts unreachable. Sizes, menus, and cards all come from
 * the page itself, so checks stay valid without downloading any video.
 */
export const BLOCK_YOUTUBE_VIDEO_ARGS = [
    "--host-resolver-rules=MAP *.googlevideo.com ~NOTFOUND",
] as const;

async function readPlayerResponse(page: Page, timeoutMs: number): Promise<unknown> {
    const videoId = new URL(page.url()).searchParams.get("v");
    const handle = await page.waitForFunction(
        (expectedId) => {
            type PlayerResponse = { videoDetails?: { videoId?: string } };
            const initial = (window as unknown as { ytInitialPlayerResponse?: PlayerResponse })
                .ytInitialPlayerResponse;
            const player = document.querySelector("#movie_player") as unknown as {
                getPlayerResponse?: () => PlayerResponse | undefined;
            } | null;
            return (
                [initial, player?.getPlayerResponse?.()].find(
                    (r) => r?.videoDetails?.videoId === expectedId,
                ) ?? null
            );
        },
        videoId,
        { timeout: timeoutMs },
    );
    return await handle.jsonValue();
}

/** The open watch page's own formats, or null when they cannot be read. */
export async function readYoutubeTruth(
    page: Page,
    timeoutMs: number,
): Promise<YoutubePlayerGroundTruth | null> {
    return parseYoutubePlayerGroundTruth(
        await readPlayerResponse(page, timeoutMs).catch(() => null),
    );
}

export function hasPlayableFormats(truth: YoutubePlayerGroundTruth): boolean {
    return truth.playabilityStatus === "OK" && truth.videoBytesByHeight.size > 0;
}
