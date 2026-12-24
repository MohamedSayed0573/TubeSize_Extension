import { describe, expect, test } from "bun:test";

import { MediaEstimateError } from "@shared/domain/mediaEstimateError";
import { clearMediaCache } from "@shared/extension/mediaCache";

import { estimateYoutube as estimateYoutubeEffect } from "@/entrypoints/background/platforms/youtube";
import { extractYtInitialResponse as extractYtInitialResponseEffect } from "@/entrypoints/background/platforms/youtube/innertube";

import { asPromise } from "../../asPromise";
import { stubFetch } from "../../fetchStub";
import { readAsset, wrapPlayer } from "./helpers";

const estimateYoutube = asPromise(estimateYoutubeEffect);
const extractYtInitialResponse = asPromise(extractYtInitialResponseEffect);

describe("estimateYoutube playability classification", () => {
    test("classifies playabilityStatus offline, restricted, unavailable, missing streamingData, and network errors", async () => {
        await clearMediaCache();

        await expect(
            estimateYoutube(
                { kind: "media", platform: "youtube", mediaId: "off12345678", isShorts: false },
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
        ).rejects.toMatchObject({
            name: "MediaEstimateError",
            code: "stream_offline",
            message: "Premieres in 2 hours",
        });

        await expect(
            estimateYoutube(
                { kind: "media", platform: "youtube", mediaId: "age12345678", isShorts: false },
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
        ).rejects.toMatchObject({
            name: "MediaEstimateError",
            code: "sign_in_required",
            message: expect.stringContaining("Sign in to confirm your age"),
        });

        await expect(
            estimateYoutube(
                { kind: "media", platform: "youtube", mediaId: "mem12345678", isShorts: false },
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
        ).rejects.toMatchObject({
            name: "MediaEstimateError",
            code: "members_only",
        });

        await expect(
            estimateYoutube(
                { kind: "media", platform: "youtube", mediaId: "geo12345678", isShorts: false },
                {
                    html: wrapPlayer({
                        playabilityStatus: {
                            status: "UNPLAYABLE",
                            reason: "The uploader has not made this video available in your country",
                        },
                    }),
                },
            ),
        ).rejects.toMatchObject({
            name: "MediaEstimateError",
            code: "geo_blocked",
        });

        await expect(
            estimateYoutube(
                { kind: "media", platform: "youtube", mediaId: "prv12345678", isShorts: false },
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
        ).rejects.toMatchObject({
            name: "MediaEstimateError",
            code: "restricted_content",
        });

        await expect(
            estimateYoutube(
                { kind: "media", platform: "youtube", mediaId: "del12345678", isShorts: false },
                {
                    html: wrapPlayer({
                        playabilityStatus: {
                            status: "ERROR",
                            reason: "Video unavailable",
                        },
                    }),
                },
            ),
        ).rejects.toEqual(new MediaEstimateError("unavailable", "Video unavailable"));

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
        await expect(
            estimateYoutube({
                kind: "media",
                platform: "youtube",
                mediaId: "nof12345678",
                isShorts: false,
            }),
        ).rejects.toMatchObject({
            name: "MediaEstimateError",
            code: "no_formats",
        });

        stubFetch(async () => new Response("Too Many Requests", { status: 429 }));
        await expect(
            estimateYoutube({
                kind: "media",
                platform: "youtube",
                mediaId: "net12345678",
                isShorts: false,
            }),
        ).rejects.toMatchObject({
            name: "MediaEstimateError",
            code: "rate_limited",
        });

        await expect(
            estimateYoutube(
                { kind: "media", platform: "youtube", mediaId: "arb12345678", isShorts: false },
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
        ).rejects.toMatchObject({
            name: "MediaEstimateError",
            code: "restricted_content",
        });

        await expect(
            estimateYoutube(
                { kind: "media", platform: "youtube", mediaId: "ypc12345678", isShorts: false },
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
        ).rejects.toMatchObject({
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
        await expect(
            estimateYoutube({
                kind: "media",
                platform: "youtube",
                mediaId: "bdy12345678",
                isShorts: false,
            }),
        ).rejects.toMatchObject({
            name: "MediaEstimateError",
            code: "network_error",
        });

        const validWatchHtml = `<script>var ytInitialPlayerResponse = ${readAsset("ytInitialPlayerResponse.json")};</script>`;
        const staleFetchSpy = stubFetch(async () => new Response(validWatchHtml, { status: 200 }));
        const recovered = await extractYtInitialResponse(
            "I82j7AzMU80",
            wrapPlayer({
                playabilityStatus: { status: "LIVE_STREAM_OFFLINE", reason: "Old stream offline" },
                videoDetails: { videoId: "staleVideoId" },
            }),
        );
        expect(recovered.videoDetails.videoId).toBe("I82j7AzMU80");
        expect(staleFetchSpy).toHaveBeenCalledTimes(1);
    });

    test("distinguishes non-auth proceedButton from sign-in markers, supports playerInterstitialRenderer, nullable playability fields, and HLS-only streamingData", async () => {
        await clearMediaCache();

        await expect(
            estimateYoutube(
                { kind: "media", platform: "youtube", mediaId: "unv12345678", isShorts: false },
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
                                                browseEndpoint: { browseId: "FEwhat_to_watch" },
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
        ).rejects.toMatchObject({
            name: "MediaEstimateError",
            code: "unavailable",
        });

        await expect(
            estimateYoutube(
                { kind: "media", platform: "youtube", mediaId: "sgn12345678", isShorts: false },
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
        ).rejects.toMatchObject({
            name: "MediaEstimateError",
            code: "sign_in_required",
        });

        await expect(
            estimateYoutube(
                { kind: "media", platform: "youtube", mediaId: "int12345678", isShorts: false },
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
                                                        innertubeCommand: { signInEndpoint: {} },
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
        ).rejects.toMatchObject({
            name: "MediaEstimateError",
            code: "sign_in_required",
        });

        await expect(
            estimateYoutube(
                { kind: "media", platform: "youtube", mediaId: "nul12345678", isShorts: false },
                {
                    html: wrapPlayer({
                        playabilityStatus: {
                            status: "LIVE_STREAM_OFFLINE",
                            reason: "Live event will begin in 30 minutes",
                            errorScreen: {
                                playerErrorMessageRenderer: {
                                    reason: { simpleText: "Live event will begin in 30 minutes" },
                                    subreason: null,
                                },
                            },
                        },
                    }),
                },
            ),
        ).rejects.toMatchObject({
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
        await expect(
            estimateYoutube({
                kind: "media",
                platform: "youtube",
                mediaId: "hls12345678",
                isShorts: false,
            }),
        ).rejects.toMatchObject({
            name: "MediaEstimateError",
            code: "no_formats",
        });
    });
});
