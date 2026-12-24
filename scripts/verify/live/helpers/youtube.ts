import type { Page } from "@playwright/test";
import { z } from "zod";

export const YOUTUBE_VOD_URL = "https://www.youtube.com/watch?v=aqz-KE-bpKQ"; // Big Buck Bunny, Blender Foundation

/**
 * Makes YouTube's video hosts unreachable. Sizes, menus, and cards all come from
 * the page itself, so checks stay valid without downloading any video.
 */
export const BLOCK_YOUTUBE_VIDEO_ARGS = [
    "--host-resolver-rules=MAP *.googlevideo.com ~NOTFOUND",
] as const;

const youtubePlayerResponseSchema = z.object({
    playabilityStatus: z.object({ status: z.string() }).optional(),
    videoDetails: z
        .object({
            videoId: z.string(),
            isLive: z.boolean().optional(),
            lengthSeconds: z.coerce.number().optional(),
        })
        .optional(),
    streamingData: z
        .object({
            adaptiveFormats: z
                .array(
                    z.object({
                        itag: z.number(),
                        mimeType: z.string().optional(),
                        qualityLabel: z.string().optional(),
                        height: z.number().optional(),
                        contentLength: z.coerce.number().optional(),
                        bitrate: z.number().optional(),
                    }),
                )
                .default([]),
        })
        .optional(),
});

/**
 * Sizes YouTube's own watch page reports. VOD values are total bytes from
 * `contentLength`; live values are bytes per hour from `bitrate`, matching the
 * unit the popup shows for each content type.
 */
export interface YoutubePlayerGroundTruth {
    videoId: string;
    isLive: boolean;
    playabilityStatus: string;
    durationSeconds?: number;
    videoBytesByHeight: Map<number, number[]>;
    audioBytes: number[];
}

export function parseYoutubePlayerGroundTruth(raw: unknown): YoutubePlayerGroundTruth | null {
    const parsed = youtubePlayerResponseSchema.safeParse(raw);
    if (!parsed.success || !parsed.data.videoDetails) return null;
    const { playabilityStatus, videoDetails, streamingData } = parsed.data;
    const isLive = videoDetails.isLive ?? false;

    const videoBytesByHeight = new Map<number, number[]>();
    const audioBytes: number[] = [];
    for (const format of streamingData?.adaptiveFormats ?? []) {
        const bytes = isLive ? ((format.bitrate ?? 0) * 3600) / 8 : (format.contentLength ?? 0);
        if (!(bytes > 0)) continue;
        if (format.mimeType?.startsWith("audio/")) {
            audioBytes.push(bytes);
            continue;
        }
        if (!format.mimeType?.startsWith("video/")) continue;
        // Nominal resolution: YouTube's own qualityLabel, not the pixel height.
        const labelHeight = Number.parseInt(format.qualityLabel ?? "", 10);
        const height = Number.isNaN(labelHeight) ? (format.height ?? 0) : labelHeight;
        if (height <= 0) continue;
        videoBytesByHeight.set(height, [...(videoBytesByHeight.get(height) ?? []), bytes]);
    }

    return {
        videoId: videoDetails.videoId,
        isLive,
        playabilityStatus: playabilityStatus?.status ?? "UNKNOWN",
        ...(videoDetails.lengthSeconds ? { durationSeconds: videoDetails.lengthSeconds } : {}),
        videoBytesByHeight,
        audioBytes,
    };
}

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
