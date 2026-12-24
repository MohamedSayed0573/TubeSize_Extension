import { MediaEstimateError } from "@shared/domain/mediaEstimateError";
import { Effect, RcMap, Scope } from "effect";
import { z } from "zod";

import { attempt, fetchText, toMediaEstimateError } from "@/entrypoints/background/media";

import { classifyYoutubePlayability, ytPlayabilityStatusSchema } from "./playability";

const YT_INITIAL_PLAYER_ASSIGNMENT_REGEX = /\bytInitialPlayerResponse\s*=\s*\{/g;

const ytEnvelopeSchema = z.object({
    playabilityStatus: ytPlayabilityStatusSchema.nullish(),
    videoDetails: z
        .object({
            videoId: z.string().nullish(),
        })
        .nullish(),
    streamingData: z.unknown().nullish(),
});

const ytInitialSchema = z.object({
    videoDetails: z.object({
        videoId: z.string(),
        title: z.string(),
        lengthSeconds: z.string(),
        isLive: z.boolean().optional(),
        author: z.string(),
        thumbnail: z.object({
            thumbnails: z.array(
                z.object({
                    url: z.string(),
                    width: z.number(),
                    height: z.number(),
                }),
            ),
        }),
    }),
    microformat: z
        .object({
            playerMicroformatRenderer: z.object({
                ownerProfileUrl: z.string().optional(),
            }),
        })
        .optional(),
    streamingData: z.object({
        adaptiveFormats: z.array(
            z.object({
                itag: z.number(),
                height: z.number().optional(),
                fps: z.number().optional(),
                qualityLabel: z.string().optional(),
                contentLength: z.string().optional(),
                bitrate: z.number().optional(),
                mimeType: z.string().optional(),
            }),
        ),
    }),
});

export type ytInitialPlayerResponse = z.infer<typeof ytInitialSchema>;

function downloadWatchPage(mediaId: string): Effect.Effect<string, MediaEstimateError> {
    return fetchText(`https://www.youtube.com/watch?v=${mediaId}`, {
        init: {
            method: "GET",
            credentials: "include",
            headers: { "Accept-Language": "en-US,en;q=0.9" },
        },
        fetchErrorPrefix: "HTTP",
        readErrorPrefix: "HTTP",
    });
}

/** Callers asking for the same video share one download, which stops once all of them are gone. */
const watchPages = Effect.runSync(
    RcMap.make({ lookup: downloadWatchPage }).pipe(
        Effect.provideService(Scope.Scope, Scope.makeUnsafe()),
    ),
);

export function extractJsonObject(source: string, openBraceIndex: number): string | undefined {
    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = openBraceIndex; i < source.length; i++) {
        const ch = source[i];
        if (inString) {
            if (escaped) {
                escaped = false;
            } else if (ch === "\\") {
                escaped = true;
            } else if (ch === '"') {
                inString = false;
            }
            continue;
        }

        if (ch === '"') {
            inString = true;
        } else if (ch === "{") {
            depth++;
        } else if (ch === "}") {
            depth--;
            if (depth === 0) {
                return source.slice(openBraceIndex, i + 1);
            }
        }
    }

    return undefined;
}

function hasAdaptiveFormats(streamingData: unknown): boolean {
    return (
        typeof streamingData === "object" &&
        streamingData !== null &&
        "adaptiveFormats" in streamingData &&
        Array.isArray(streamingData.adaptiveFormats)
    );
}

type ParseYtInitialResult =
    | { ok: true; data: ytInitialPlayerResponse }
    | { ok: false; error: Error; definitive: boolean };

function tryParseYtInitialFromHtml(html: string, mediaId: string): ParseYtInitialResult {
    let lastError: Error | undefined;
    let playabilityError: MediaEstimateError | undefined;

    for (const match of html.matchAll(YT_INITIAL_PLAYER_ASSIGNMENT_REGEX)) {
        const openBraceIndex = match.index + match[0].length - 1;
        const jsonText = extractJsonObject(html, openBraceIndex);
        if (!jsonText) continue;

        try {
            const data = JSON.parse(jsonText) as unknown;
            const envelope = ytEnvelopeSchema.safeParse(data);
            if (envelope.success) {
                const candidateVideoId = envelope.data.videoDetails?.videoId;
                if (candidateVideoId && candidateVideoId !== mediaId) {
                    lastError = new Error(
                        "Video ID mismatch between extracted data and requested video",
                    );
                    continue;
                }

                if (envelope.data.playabilityStatus) {
                    const classified = classifyYoutubePlayability(envelope.data.playabilityStatus);
                    if (classified) {
                        playabilityError = classified;
                        continue;
                    }
                }
            }

            const ytInitial = ytInitialSchema.safeParse(data);
            if (!ytInitial.success) {
                if (
                    envelope.success &&
                    envelope.data.videoDetails?.videoId === mediaId &&
                    !hasAdaptiveFormats(envelope.data.streamingData)
                ) {
                    lastError = new MediaEstimateError(
                        "no_formats",
                        "No streaming data found for this video",
                    );
                } else {
                    lastError = ytInitial.error;
                }
                continue;
            }

            if (ytInitial.data.videoDetails.videoId !== mediaId) {
                lastError = new Error(
                    "Video ID mismatch between extracted data and requested video",
                );
                continue;
            }
            return { ok: true, data: ytInitial.data };
        } catch (err) {
            lastError = err instanceof Error ? err : new Error(String(err));
        }
    }

    if (playabilityError) {
        return { ok: false, error: playabilityError, definitive: true };
    }

    return { ok: false, error: lastError ?? new Error("No match found"), definitive: false };
}

export const extractYtInitialResponse = Effect.fnUntraced(function* (
    mediaId: string,
    html: string | undefined,
): Effect.fn.Return<ytInitialPlayerResponse, MediaEstimateError> {
    if (html) {
        const parsed = yield* attempt(() => tryParseYtInitialFromHtml(html, mediaId));
        if (parsed.ok) return parsed.data;
        if (parsed.definitive) return yield* Effect.fail(toMediaEstimateError(parsed.error));
    }

    const fetchedHtml = yield* Effect.scoped(RcMap.get(watchPages, mediaId));
    const parsed = yield* attempt(() => tryParseYtInitialFromHtml(fetchedHtml, mediaId));
    if (!parsed.ok) return yield* Effect.fail(toMediaEstimateError(parsed.error));
    return parsed.data;
});
