import { describe, expect, test } from "bun:test";

import { MediaEstimateError } from "@shared/domain/mediaEstimateError";
import { clearMediaCache } from "@shared/extension/mediaCache";
import { Effect } from "effect";

import { estimateYoutube } from "@/entrypoints/background/platforms/youtube";
import { extractYtInitialResponse } from "@/entrypoints/background/platforms/youtube/innertube";

import { effectTest } from "../../effectTest";
import { stubFetch } from "../../fetchStub";
import { readAsset, wrapPlayer } from "./helpers";

describe("estimateYoutube playability classification", () => {
    test(
        "classifies playabilityStatus offline, restricted, unavailable, missing streamingData, and network errors",
        effectTest(function* () {
            yield* Effect.promise(() => clearMediaCache());

            expect(
                yield* Effect.flip(
                    estimateYoutube(
                        {
                            kind: "media",
                            platform: "youtube",
                            mediaId: "off12345678",
                            isShorts: false,
                        },
                        {
                            html: wrapPlayer({
                                playabilityStatus: {
                                    status: "LIVE_STREAM_OFFLINE",
                                    reason: "Premieres in 2 hours",
                                },
                                videoDetails: { videoId: "off12345678" },
                            }),
                        },
                    ),
                ),
            ).toMatchObject({
                name: "MediaEstimateError",
                code: "stream_offline",
                message: "Premieres in 2 hours",
            });

            expect(
                yield* Effect.flip(
                    estimateYoutube(
                        {
                            kind: "media",
                            platform: "youtube",
                            mediaId: "age12345678",
                            isShorts: false,
                        },
                        {
                            html: wrapPlayer({
                                playabilityStatus: {
                                    status: "LOGIN_REQUIRED",
                                    reason: "Sign in to confirm your age",
                                    messages: ["This video may be inappropriate for some users."],
                                },
                                videoDetails: { videoId: "age12345678" },
                            }),
                        },
                    ),
                ),
            ).toMatchObject({
                name: "MediaEstimateError",
                code: "sign_in_required",
                message: expect.stringContaining("Sign in to confirm your age"),
            });

            expect(
                yield* Effect.flip(
                    estimateYoutube(
                        {
                            kind: "media",
                            platform: "youtube",
                            mediaId: "mem12345678",
                            isShorts: false,
                        },
                        {
                            html: wrapPlayer({
                                playabilityStatus: {
                                    status: "UNPLAYABLE",
                                    reason: "Join this channel to get access to members-only content like this video.",
                                },
                                videoDetails: { videoId: "mem12345678" },
                            }),
                        },
                    ),
                ),
            ).toMatchObject({
                name: "MediaEstimateError",
                code: "members_only",
            });

            expect(
                yield* Effect.flip(
                    estimateYoutube(
                        {
                            kind: "media",
                            platform: "youtube",
                            mediaId: "geo12345678",
                            isShorts: false,
                        },
                        {
                            html: wrapPlayer({
                                playabilityStatus: {
                                    status: "UNPLAYABLE",
                                    reason: "The uploader has not made this video available in your country",
                                },
                            }),
                        },
                    ),
                ),
            ).toMatchObject({
                name: "MediaEstimateError",
                code: "geo_blocked",
            });

            expect(
                yield* Effect.flip(
                    estimateYoutube(
                        {
                            kind: "media",
                            platform: "youtube",
                            mediaId: "prv12345678",
                            isShorts: false,
                        },
                        {
                            html: wrapPlayer({
                                playabilityStatus: {
                                    status: "ERROR",
                                    reason: "Video unavailable",
                                    errorScreen: {
                                        playerErrorMessageRenderer: {
                                            subreason: { simpleText: "This video is private" },
                                        },
                                    },
                                },
                            }),
                        },
                    ),
                ),
            ).toMatchObject({
                name: "MediaEstimateError",
                code: "restricted_content",
            });

            expect(
                yield* Effect.flip(
                    estimateYoutube(
                        {
                            kind: "media",
                            platform: "youtube",
                            mediaId: "del12345678",
                            isShorts: false,
                        },
                        {
                            html: wrapPlayer({
                                playabilityStatus: {
                                    status: "ERROR",
                                    reason: "Video unavailable",
                                },
                            }),
                        },
                    ),
                ),
            ).toEqual(new MediaEstimateError("unavailable", "Video unavailable"));

            stubFetch(
                async () =>
                    new Response(
                        wrapPlayer({
                            playabilityStatus: { status: "OK" },
                            videoDetails: {
                                videoId: "nof12345678",
                                title: "No Streams",
                                lengthSeconds: "60",
                                author: "Channel",
                                thumbnail: { thumbnails: [] },
                            },
                        }),
                        { status: 200 },
                    ),
            );
            expect(
                yield* Effect.flip(
                    estimateYoutube({
                        kind: "media",
                        platform: "youtube",
                        mediaId: "nof12345678",
                        isShorts: false,
                    }),
                ),
            ).toMatchObject({
                name: "MediaEstimateError",
                code: "no_formats",
            });

            stubFetch(async () => new Response("Too Many Requests", { status: 429 }));
            expect(
                yield* Effect.flip(
                    estimateYoutube({
                        kind: "media",
                        platform: "youtube",
                        mediaId: "net12345678",
                        isShorts: false,
                    }),
                ),
            ).toMatchObject({
                name: "MediaEstimateError",
                code: "rate_limited",
            });

            expect(
                yield* Effect.flip(
                    estimateYoutube(
                        {
                            kind: "media",
                            platform: "youtube",
                            mediaId: "arb12345678",
                            isShorts: false,
                        },
                        {
                            html: wrapPlayer({
                                playabilityStatus: {
                                    status: "ERROR",
                                    reason: "الفيديو غير متاح",
                                    errorScreen: {
                                        playerErrorMessageRenderer: {
                                            subreason: { simpleText: "هذا الفيديو خاص" },
                                        },
                                    },
                                },
                            }),
                        },
                    ),
                ),
            ).toMatchObject({
                name: "MediaEstimateError",
                code: "restricted_content",
            });

            expect(
                yield* Effect.flip(
                    estimateYoutube(
                        {
                            kind: "media",
                            platform: "youtube",
                            mediaId: "ypc12345678",
                            isShorts: false,
                        },
                        {
                            html: wrapPlayer({
                                playabilityStatus: {
                                    status: "UNPLAYABLE",
                                    reason: "Localized payment prompt",
                                    errorScreen: {
                                        playerLegacyDesktopYpcOfferRenderer: { offerId: "offer_1" },
                                    },
                                },
                            }),
                        },
                    ),
                ),
            ).toMatchObject({
                name: "MediaEstimateError",
                code: "members_only",
            });

            stubFetch(async () => {
                const response = new Response("", { status: 200 });
                response.text = async () => {
                    throw new DOMException("The operation timed out.", "TimeoutError");
                };
                return response;
            });
            expect(
                yield* Effect.flip(
                    estimateYoutube({
                        kind: "media",
                        platform: "youtube",
                        mediaId: "bdy12345678",
                        isShorts: false,
                    }),
                ),
            ).toMatchObject({
                name: "MediaEstimateError",
                code: "network_error",
            });

            const validWatchHtml = `<script>var ytInitialPlayerResponse = ${readAsset("ytInitialPlayerResponse.json")};</script>`;
            const staleFetchSpy = stubFetch(
                async () => new Response(validWatchHtml, { status: 200 }),
            );
            const recovered = yield* extractYtInitialResponse(
                "I82j7AzMU80",
                wrapPlayer({
                    playabilityStatus: {
                        status: "LIVE_STREAM_OFFLINE",
                        reason: "Old stream offline",
                    },
                    videoDetails: { videoId: "staleVideoId" },
                }),
            );
            expect(recovered.videoDetails.videoId).toBe("I82j7AzMU80");
            expect(staleFetchSpy).toHaveBeenCalledTimes(1);
        }),
    );

    test(
        "distinguishes non-auth proceedButton from sign-in markers, supports playerInterstitialRenderer, nullable playability fields, and HLS-only streamingData",
        effectTest(function* () {
            yield* Effect.promise(() => clearMediaCache());

            expect(
                yield* Effect.flip(
                    estimateYoutube(
                        {
                            kind: "media",
                            platform: "youtube",
                            mediaId: "unv12345678",
                            isShorts: false,
                        },
                        {
                            html: wrapPlayer({
                                playabilityStatus: {
                                    status: "ERROR",
                                    reason: "Video unavailable",
                                    errorScreen: {
                                        playerErrorMessageRenderer: {
                                            reason: { simpleText: "Video unavailable" },
                                            proceedButton: {
                                                buttonRenderer: {
                                                    navigationEndpoint: {
                                                        browseEndpoint: {
                                                            browseId: "FEwhat_to_watch",
                                                        },
                                                    },
                                                },
                                            },
                                            icon: { iconType: "ERROR_OUTLINE" },
                                        },
                                    },
                                },
                            }),
                        },
                    ),
                ),
            ).toMatchObject({
                name: "MediaEstimateError",
                code: "unavailable",
            });

            expect(
                yield* Effect.flip(
                    estimateYoutube(
                        {
                            kind: "media",
                            platform: "youtube",
                            mediaId: "sgn12345678",
                            isShorts: false,
                        },
                        {
                            html: wrapPlayer({
                                playabilityStatus: {
                                    status: "ERROR",
                                    reason: "Localized error",
                                    errorScreen: {
                                        playerErrorMessageRenderer: {
                                            proceedButton: {
                                                buttonRenderer: {
                                                    navigationEndpoint: { signInEndpoint: {} },
                                                },
                                            },
                                        },
                                    },
                                },
                            }),
                        },
                    ),
                ),
            ).toMatchObject({
                name: "MediaEstimateError",
                code: "sign_in_required",
            });

            expect(
                yield* Effect.flip(
                    estimateYoutube(
                        {
                            kind: "media",
                            platform: "youtube",
                            mediaId: "int12345678",
                            isShorts: false,
                        },
                        {
                            html: wrapPlayer({
                                playabilityStatus: {
                                    status: "ERROR",
                                    reason: "Video unavailable",
                                    errorScreen: {
                                        playerInterstitialRenderer: {
                                            content: {
                                                interstitialViewModel: {
                                                    title: { content: "Private video" },
                                                    description: {
                                                        content:
                                                            "Sign in if you have been granted access to this video",
                                                    },
                                                    primaryButton: {
                                                        buttonViewModel: {
                                                            accessibilityId:
                                                                "id.interstitial_sign_in_button",
                                                            onTap: {
                                                                innertubeCommand: {
                                                                    signInEndpoint: {},
                                                                },
                                                            },
                                                        },
                                                    },
                                                },
                                            },
                                        },
                                    },
                                },
                            }),
                        },
                    ),
                ),
            ).toMatchObject({
                name: "MediaEstimateError",
                code: "sign_in_required",
            });

            expect(
                yield* Effect.flip(
                    estimateYoutube(
                        {
                            kind: "media",
                            platform: "youtube",
                            mediaId: "nul12345678",
                            isShorts: false,
                        },
                        {
                            html: wrapPlayer({
                                playabilityStatus: {
                                    status: "LIVE_STREAM_OFFLINE",
                                    reason: "Live event will begin in 30 minutes",
                                    errorScreen: {
                                        playerErrorMessageRenderer: {
                                            reason: {
                                                simpleText: "Live event will begin in 30 minutes",
                                            },
                                            subreason: null,
                                        },
                                    },
                                },
                            }),
                        },
                    ),
                ),
            ).toMatchObject({
                name: "MediaEstimateError",
                code: "stream_offline",
            });

            stubFetch(
                async () =>
                    new Response(
                        wrapPlayer({
                            playabilityStatus: { status: "OK" },
                            videoDetails: {
                                videoId: "hls12345678",
                                title: "HLS Only",
                                lengthSeconds: "60",
                                author: "Channel",
                                thumbnail: { thumbnails: [] },
                            },
                            streamingData: {
                                expiresInSeconds: "21540",
                                hlsManifestUrl: "https://manifest.googlevideo.com/api/manifest/hls",
                            },
                        }),
                        { status: 200 },
                    ),
            );
            expect(
                yield* Effect.flip(
                    estimateYoutube({
                        kind: "media",
                        platform: "youtube",
                        mediaId: "hls12345678",
                        isShorts: false,
                    }),
                ),
            ).toMatchObject({
                name: "MediaEstimateError",
                code: "no_formats",
            });
        }),
    );
});
