import { describe, expect, test } from "bun:test";

import type { MediaEstimateErrorCode } from "@shared/domain/mediaEstimateError";
import { Effect } from "effect";

import { estimateYoutube } from "@/entrypoints/background/platforms/youtube";

import { effectTest } from "../../effectTest";
import { stubFetch } from "../../fetchStub";
import { wrapPlayer } from "./helpers";

const VIDEO = {
    kind: "media",
    platform: "youtube",
    mediaId: "vid12345678",
    isShorts: false,
} as const;

describe("estimateYoutube playability classification", () => {
    test.each<[string, MediaEstimateErrorCode, Record<string, unknown>]>([
        [
            "a premiere that has not started",
            "stream_offline",
            { status: "LIVE_STREAM_OFFLINE", reason: "Premieres in 2 hours" },
        ],
        [
            "an offline stream with a null subreason",
            "stream_offline",
            {
                status: "LIVE_STREAM_OFFLINE",
                reason: "Live event will begin in 30 minutes",
                errorScreen: { playerErrorMessageRenderer: { subreason: null } },
            },
        ],
        [
            "an age-restricted video",
            "sign_in_required",
            { status: "LOGIN_REQUIRED", reason: "Sign in to confirm your age" },
        ],
        [
            "a sign-in button with a localized reason",
            "sign_in_required",
            {
                status: "ERROR",
                reason: "Localized error",
                errorScreen: {
                    playerErrorMessageRenderer: {
                        proceedButton: {
                            buttonRenderer: { navigationEndpoint: { signInEndpoint: {} } },
                        },
                    },
                },
            },
        ],
        [
            "a private-video sign-in screen",
            "sign_in_required",
            {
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
                                        accessibilityId: "id.interstitial_sign_in_button",
                                        onTap: { innertubeCommand: { signInEndpoint: {} } },
                                    },
                                },
                            },
                        },
                    },
                },
            },
        ],
        [
            "a members-only video",
            "members_only",
            {
                status: "UNPLAYABLE",
                reason: "Join this channel to get access to members-only content like this video.",
            },
        ],
        [
            "a purchase offer with a localized reason",
            "members_only",
            {
                status: "UNPLAYABLE",
                reason: "Localized payment prompt",
                errorScreen: {
                    playerLegacyDesktopYpcOfferRenderer: { offerId: "offer_1" },
                },
            },
        ],
        [
            "a geo-blocked video",
            "geo_blocked",
            {
                status: "UNPLAYABLE",
                reason: "The uploader has not made this video available in your country",
            },
        ],
        [
            "a private video",
            "restricted_content",
            {
                status: "ERROR",
                reason: "Video unavailable",
                errorScreen: {
                    playerErrorMessageRenderer: {
                        subreason: { simpleText: "This video is private" },
                    },
                },
            },
        ],
        [
            "a private video on an Arabic page",
            "restricted_content",
            {
                status: "ERROR",
                reason: "الفيديو غير متاح",
                errorScreen: {
                    playerErrorMessageRenderer: {
                        subreason: { simpleText: "هذا الفيديو خاص" },
                    },
                },
            },
        ],
        [
            "a deleted video whose button only leads home",
            "unavailable",
            {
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
        ],
    ])(
        "classifies %s as %s",
        effectTest(function* (_case, code, playabilityStatus) {
            const html = wrapPlayer({ playabilityStatus });

            expect(yield* Effect.flip(estimateYoutube(VIDEO, { html }))).toMatchObject({ code });
        }),
    );

    test.each<[string, Record<string, unknown>]>([
        ["no streaming data", {}],
        [
            "only an HLS manifest",
            {
                streamingData: {
                    hlsManifestUrl: "https://manifest.googlevideo.com/api/manifest/hls",
                },
            },
        ],
    ])(
        "fails with no_formats when a playable video has %s",
        effectTest(function* (_case, extra) {
            const html = wrapPlayer({
                playabilityStatus: { status: "OK" },
                videoDetails: { videoId: VIDEO.mediaId },
                ...extra,
            });
            stubFetch(() => new Response(html));

            expect(yield* Effect.flip(estimateYoutube(VIDEO))).toMatchObject({
                code: "no_formats",
            });
        }),
    );
});
