import type {
    LiveMediaEstimate,
    MediaEstimate,
    VodMediaEstimate,
} from "@app-types/platforms.types";
import type { MediaEstimateError, MediaEstimateErrorCode } from "@shared/domain/mediaEstimateError";
import { isTwitchLogin, type ParsedTwitchMedia } from "@shared/domain/platformUrl";
import { getMediaCache, saveMediaCache } from "@shared/extension/mediaCache";
import type { PageHtmlFetcher } from "@shared/utils/utils";
import { storage } from "@wxt-dev/storage";
import * as cheerio from "cheerio";
import { Deferred, Effect } from "effect";
import { z } from "zod";

import type { VideoMetadataInput } from "@/db";
import {
    attemptPromise,
    failWith,
    fetchJson,
    fetchText,
    resolveHlsStreams,
    toVodFormats,
} from "@/entrypoints/background/media";

const TWITCH_GQL_GRAPHQL_QUERY = `
        query PlaybackAccessToken_Template(
        $login: String!,
        $isLive: Boolean!,
        $vodID: ID!,
        $isVod: Boolean!,
        $playerType: String!,
        $platform: String!
        ) {
        streamPlaybackAccessToken(
            channelName: $login,
            params: {
            platform: $platform,
            playerBackend: "mediaplayer",
            playerType: $playerType
            }
        ) @include(if: $isLive) {
            value
            signature
            authorization {
            isForbidden
            forbiddenReasonCode
            }
            __typename
        }
        videoPlaybackAccessToken(
            id: $vodID,
            params: {
            platform: $platform,
            playerBackend: "mediaplayer",
            playerType: $playerType
            }
        ) @include(if: $isVod) {
            value
            signature
            __typename
        }
        video(id: $vodID) @include(if: $isVod) {
            lengthSeconds
            title
            owner {
                login
                displayName
            }
        }
    }
`;

const twitchAuthorizationSchema = z.object({
    isForbidden: z.boolean().nullish(),
    forbiddenReasonCode: z.string().nullish(),
});

const twitchGqlResponseSchema = z.object({
    data: z.object({
        streamPlaybackAccessToken: z
            .object({
                value: z.string().nullish(),
                signature: z.string().nullish(),
                authorization: twitchAuthorizationSchema.nullish(),
            })
            .nullish(),
        videoPlaybackAccessToken: z
            .object({
                value: z.string().nullish(),
                signature: z.string().nullish(),
            })
            .nullish(),
        video: z
            .object({
                lengthSeconds: z.number(),
                title: z.string().nullish(),
                owner: z
                    .object({
                        login: z.string().nullish(),
                        displayName: z.string().nullish(),
                    })
                    .nullish(),
            })
            .nullish(),
    }),
});

const twitchLdGraphNodeSchema = z.object({
    "@type": z.string(),
    name: z.string().nullish(),
    description: z.string().nullish(),
    alternateName: z.string().nullish(),
    thumbnailUrl: z.union([z.string(), z.array(z.string())]).nullish(),
});

const twitchPageLdJsonSchema = z.object({
    "@graph": z.array(twitchLdGraphNodeSchema),
});

type TwitchTokenData = {
    value: string;
    signature: string;
    durationSeconds?: number;
    title?: string;
    ownerLogin?: string;
    ownerDisplayName?: string;
};

type TwitchGqlVariables = {
    login: string;
    isLive: boolean;
    vodID: string;
    isVod: boolean;
    playerType: string;
    platform: string;
};

const twitchClientIdItem = storage.defineItem<string>("local:twitchClientId");

let clientIdRefresh: Deferred.Deferred<string, MediaEstimateError> | undefined;

const fetchTwitchClientId = Effect.fnUntraced(function* (
    url: string,
): Effect.fn.Return<string, MediaEstimateError> {
    const html = yield* fetchText(url, {
        fetchErrorPrefix: "Failed to fetch Twitch page",
        readErrorPrefix: "Failed to read Twitch page",
    });
    const clientId = html.match(/clientId\s*=\s*"(.*?)"/)?.[1];
    if (!clientId) {
        return yield* failWith("unknown", "Failed to extract client ID from Twitch page");
    }

    yield* attemptPromise(() => twitchClientIdItem.setValue(clientId));
    return clientId;
});

function refreshTwitchClientId(url: string): Effect.Effect<string, MediaEstimateError> {
    return Effect.suspend(() => {
        if (clientIdRefresh) return Deferred.await(clientIdRefresh);

        const refresh = Deferred.makeUnsafe<string, MediaEstimateError>();
        clientIdRefresh = refresh;
        return fetchTwitchClientId(url).pipe(
            Effect.onExit((exit) => {
                clientIdRefresh = undefined;
                return Effect.asVoid(Deferred.done(refresh, exit));
            }),
        );
    });
}

function isClientIdRejection({ status }: MediaEstimateError): boolean {
    return status === 400 || status === 401;
}

function classifyTwitchForbiddenReason(reasonCode: string | undefined): MediaEstimateErrorCode {
    const normalized = reasonCode?.trim().toUpperCase();
    if (!normalized) return "restricted_content";
    if (normalized.includes("SUBSCRIBER") || normalized.includes("SUB_ONLY")) {
        return "members_only";
    }
    if (normalized.includes("GEO")) {
        return "geo_blocked";
    }
    if (
        normalized === "UNAUTHORIZED" ||
        normalized === "LOGIN_REQUIRED" ||
        normalized === "UNAUTHENTICATED" ||
        normalized === "AGE_RESTRICTED"
    ) {
        return "sign_in_required";
    }
    return "restricted_content";
}

const getTwitchToken = Effect.fnUntraced(function* (
    clientId: string,
    variables: TwitchGqlVariables,
): Effect.fn.Return<TwitchTokenData, MediaEstimateError> {
    const headers = {
        "Client-Id": clientId,
        "Content-Type": "application/json",
    };
    const body = {
        query: TWITCH_GQL_GRAPHQL_QUERY,
        variables,
    };

    const parsedData = yield* fetchJson("https://gql.twitch.tv/gql", twitchGqlResponseSchema, {
        init: {
            method: "POST",
            headers,
            body: JSON.stringify(body),
        },
        fetchErrorPrefix: "Failed to fetch Twitch token from GQL",
        readErrorPrefix: "Failed to read Twitch token response",
    });
    const streamToken = parsedData.data.streamPlaybackAccessToken;
    const videoToken = parsedData.data.videoPlaybackAccessToken;

    if (streamToken?.authorization?.isForbidden) {
        const reason = streamToken.authorization.forbiddenReasonCode?.trim();
        return yield* failWith(
            classifyTwitchForbiddenReason(reason),
            reason
                ? `Twitch stream playback forbidden: ${reason}`
                : "Twitch stream playback is forbidden",
        );
    }

    if (!streamToken && !videoToken) {
        return yield* failWith("unavailable", "Failed to get stream playback access token");
    }

    const value = streamToken?.value ?? videoToken?.value;
    const signature = streamToken?.signature ?? videoToken?.signature;
    if (!value || !signature) {
        return yield* failWith("unavailable", "Failed to retrieve Twitch token");
    }

    const video = parsedData.data.video;
    const title = video?.title?.trim();
    return {
        value,
        signature,
        durationSeconds: video?.lengthSeconds,
        ...(title ? { title } : {}),
        ...(video?.owner?.login ? { ownerLogin: video.owner.login } : {}),
        ...(video?.owner?.displayName ? { ownerDisplayName: video.owner.displayName } : {}),
    };
});

const getTwitchTokenWithClientId = Effect.fnUntraced(function* (
    pageUrl: string,
    variables: TwitchGqlVariables,
): Effect.fn.Return<TwitchTokenData, MediaEstimateError> {
    const requestWithFreshId = refreshTwitchClientId(pageUrl).pipe(
        Effect.flatMap((clientId) => getTwitchToken(clientId, variables)),
    );

    const cachedId = yield* attemptPromise(() => twitchClientIdItem.getValue());
    if (!cachedId) return yield* requestWithFreshId;

    return yield* getTwitchToken(cachedId, variables).pipe(
        Effect.catchIf(isClientIdRejection, () =>
            attemptPromise(() => twitchClientIdItem.removeValue()).pipe(
                Effect.andThen(requestWithFreshId),
            ),
        ),
    );
});

function buildTwitchMasterUrl(tokenData: TwitchTokenData, baseUrl: string): URL {
    const masterUrl = new URL(baseUrl);
    masterUrl.searchParams.set("token", tokenData.value);
    masterUrl.searchParams.set("sig", tokenData.signature);
    masterUrl.searchParams.set("allow_source", "true");
    return masterUrl;
}

const estimateTwitchLive = Effect.fnUntraced(function* (
    channelName: string,
    isFromPopup?: boolean,
): Effect.fn.Return<LiveMediaEstimate, MediaEstimateError> {
    const twitchToken = yield* getTwitchTokenWithClientId(`https://www.twitch.tv/${channelName}`, {
        login: channelName,
        isLive: true,
        vodID: "",
        isVod: false,
        playerType: "site",
        platform: "web",
    });
    const masterUrl = buildTwitchMasterUrl(
        twitchToken,
        `https://usher.ttvnw.net/api/v2/channel/hls/${channelName}.m3u8`,
    );
    const formats = yield* resolveHlsStreams(masterUrl, {
        sampleSegments: isFromPopup,
        notFoundCode: "stream_offline",
    });

    return {
        platform: "twitch",
        contentType: "live",
        formats,
        channelName,
        channelUrl: `https://www.twitch.tv/${channelName}`,
    };
});

const estimateTwitchVod = Effect.fnUntraced(function* (
    mediaId: string,
): Effect.fn.Return<VodMediaEstimate, MediaEstimateError> {
    const cached = yield* attemptPromise(() => getMediaCache("twitch", mediaId));
    if (cached?.contentType === "vod") {
        return cached;
    }

    const twitchToken = yield* getTwitchTokenWithClientId(
        `https://www.twitch.tv/videos/${mediaId}`,
        {
            login: "",
            isLive: false,
            vodID: mediaId,
            isVod: true,
            playerType: "site",
            platform: "web",
        },
    );
    if (!twitchToken.durationSeconds) {
        return yield* failWith("unavailable", "Failed to get Twitch VOD duration");
    }
    const masterUrl = buildTwitchMasterUrl(
        twitchToken,
        `https://usher.ttvnw.net/vod/v2/${mediaId}.m3u8`,
    );
    const streams = yield* resolveHlsStreams(masterUrl);

    const ownerLogin = twitchToken.ownerLogin;
    const channelName = ownerLogin ?? twitchToken.ownerDisplayName;
    const estimate: VodMediaEstimate = {
        platform: "twitch",
        contentType: "vod",
        ...(twitchToken.title ? { title: twitchToken.title } : {}),
        ...(channelName ? { channelName } : {}),
        ...(ownerLogin ? { channelUrl: `https://www.twitch.tv/${ownerLogin}` } : {}),
        formats: toVodFormats(streams, twitchToken.durationSeconds),
        durationSeconds: twitchToken.durationSeconds,
    };
    yield* attemptPromise(() => saveMediaCache("twitch", mediaId, estimate));

    return estimate;
});

export function estimateTwitch(
    media: ParsedTwitchMedia,
    context: { isFromPopup?: boolean } = {},
): Effect.Effect<MediaEstimate, MediaEstimateError> {
    return media.contentType === "vod"
        ? estimateTwitchVod(media.mediaId)
        : estimateTwitchLive(media.channelName, context.isFromPopup);
}

interface TwitchPageMetadata {
    title: string;
    channelName: string;
    thumbnailUrl: string;
}

function parseTwitchPageMetadata(
    html: string,
    contentType: "live" | "vod",
): TwitchPageMetadata | undefined {
    const $ = cheerio.load(html);
    const ldJson = $('script[type="application/ld+json"]').html();
    if (!ldJson) return;

    const data = JSON.parse(ldJson) as unknown;
    const { "@graph": graph } = twitchPageLdJsonSchema.parse(data);

    const item = graph.find((entry) => entry["@type"] === "VideoObject");
    if (!item) return;

    const title = (contentType === "live" ? item.description : item.name) ?? "Twitch";
    const personName = graph.find((entry) => entry["@type"] === "Person")?.alternateName;
    const metaChannelName = $('meta[name="description"]').attr("content")?.split(" ")[0];
    // Real VOD pages often lack meta[name=description] but carry the channel
    // as the first word of the VideoObject description ("jynxzi went live…").
    const descriptionChannelName = item.description?.split(" ")[0];
    const nameChannelName = item.name?.match(/-\s*(\S+)\s+on Twitch/i)?.[1];

    const channelName =
        [personName, metaChannelName, descriptionChannelName, nameChannelName].find((candidate) =>
            isTwitchLogin(candidate),
        ) ?? "";
    const rawThumbnail = Array.isArray(item.thumbnailUrl)
        ? item.thumbnailUrl[0]
        : item.thumbnailUrl;

    // Twitch serves a 404_processing slate while a VOD has no thumbnail yet.
    const thumbnailUrl =
        rawThumbnail && !rawThumbnail.includes("404_processing") ? rawThumbnail : "";

    return { title, channelName, thumbnailUrl };
}

export async function fetchTwitchMetadata(
    media: ParsedTwitchMedia,
    url: string,
    fetchHtml: PageHtmlFetcher,
): Promise<VideoMetadataInput | undefined> {
    const html = await fetchHtml(url);
    if (!html) return undefined;

    const metadata = parseTwitchPageMetadata(html, media.contentType);
    if (!metadata) return undefined;

    const channelName = media.contentType === "live" ? media.channelName : metadata.channelName;

    return {
        ...metadata,
        channelName,
        channelUrl: channelName ? `https://www.twitch.tv/${channelName}` : "",
        type: "twitch",
        contentType: media.contentType,
        mediaId: media.mediaId,
        url,
    };
}
