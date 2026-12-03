import type { PlatformId, VideoContentType, VideoKey } from "@app-types/types";
import CONFIG from "@lib/constants";

export type ParsedYoutubeMedia = {
    kind: "media";
    platform: "youtube";
    mediaId: string;
    isShorts: boolean;
    playlistId?: string;
    playlistIndex?: number;
};

type ParsedYoutubePlaylist = {
    kind: "playlist";
    platform: "youtube";
    playlistId: string;
};

export type YoutubePlaylistTarget = {
    playlistId: string;
    currentVideoId?: string;
    currentIndex?: number;
};

export type ParsedTwitchMedia =
    | { kind: "media"; platform: "twitch"; contentType: "vod"; mediaId: string }
    | {
          kind: "media";
          platform: "twitch";
          contentType: "live";
          mediaId: string;
          channelName: string;
      };

export type ParsedKickMedia =
    | {
          kind: "media";
          platform: "kick";
          contentType: "vod";
          mediaId: string;
          channelName: string;
      }
    | {
          kind: "media";
          platform: "kick";
          contentType: "live";
          mediaId: string;
          channelName: string;
      };

export type ParsedPlatformMedia = ParsedYoutubeMedia | ParsedTwitchMedia | ParsedKickMedia;

export type ParsedPlatformUrl =
    | { kind: "page"; platform: PlatformId }
    | ParsedPlatformMedia
    | ParsedYoutubePlaylist;

type PlatformDescriptor<P extends PlatformId = PlatformId> = {
    readonly id: P;
    readonly displayName: string;
    readonly hosts: readonly string[];
    readonly parseUrl: (url: URL, segments: readonly string[]) => ParsedPlatformUrl;
    readonly buildVideoUrl: (
        mediaId: string,
        contentType?: VideoContentType,
        channelName?: string,
    ) => string;
};

const PLATFORM_IDS: ReadonlySet<string> = new Set(CONFIG.PLATFORMS);

const TWITCH_NON_STREAM_PATHS = new Set([
    "videos",
    "directory",
    "settings",
    "downloads",
    "search",
    "store",
    "turbo",
    "jobs",
    "p",
    "about",
    "privacy",
    "terms",
]);

const KICK_NON_STREAM_PATHS = new Set([
    "about",
    "contact",
    "terms",
    "privacy",
    "videos",
    "search",
    "following",
    "browse",
]);

const YOUTUBE_VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const YOUTUBE_PLAYLIST_ID_REGEX = /^[a-zA-Z0-9_-]{2,}$/;
const YOUTUBE_RADIO_MIX_PREFIX_REGEX = /^RD/i;
const POSITIVE_INT_REGEX = /^[1-9]\d*$/;
const TWITCH_VOD_ID_REGEX = /^[0-9]+$/;
const KICK_VIDEO_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isEstimableYoutubePlaylistId(value: string | null | undefined): value is string {
    return (
        typeof value === "string" &&
        YOUTUBE_PLAYLIST_ID_REGEX.test(value) &&
        !YOUTUBE_RADIO_MIX_PREFIX_REGEX.test(value)
    );
}

function parsePositiveIndex(value: string | null): number | undefined {
    if (!value || !POSITIVE_INT_REGEX.test(value)) return undefined;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : undefined;
}

export function isPlatformId(value: unknown): value is PlatformId {
    return typeof value === "string" && PLATFORM_IDS.has(value);
}

export function isKickVideoUuid(value: string): boolean {
    return KICK_VIDEO_UUID_REGEX.test(value);
}

function parseYoutubeUrl(parsedUrl: URL, segments: readonly string[]): ParsedPlatformUrl {
    const [first, second] = segments;

    if (segments.length === 1 && first === "playlist") {
        const list = parsedUrl.searchParams.get("list");
        if (isEstimableYoutubePlaylistId(list)) {
            return { kind: "playlist", platform: "youtube", playlistId: list };
        }
        return { kind: "page", platform: "youtube" };
    }

    let mediaId: string | null | undefined;
    let isShorts = false;
    let playlistId: string | undefined;
    let playlistIndex: number | undefined;

    if (segments.length === 1 && first === "watch") {
        mediaId = parsedUrl.searchParams.get("v");
        const list = parsedUrl.searchParams.get("list");
        if (isEstimableYoutubePlaylistId(list)) {
            playlistId = list;
            playlistIndex = parsePositiveIndex(parsedUrl.searchParams.get("index"));
        }
    } else if (segments.length === 2 && first === "shorts") {
        mediaId = second;
        isShorts = true;
    } else if (segments.length === 2 && first === "live") {
        mediaId = second;
    }

    if (mediaId && YOUTUBE_VIDEO_ID_REGEX.test(mediaId)) {
        return {
            kind: "media",
            platform: "youtube",
            mediaId,
            isShorts,
            ...(playlistId !== undefined && { playlistId }),
            ...(playlistIndex !== undefined && { playlistIndex }),
        };
    }

    return { kind: "page", platform: "youtube" };
}

function parseTwitchUrl(segments: readonly string[]): ParsedPlatformUrl {
    const [first, second] = segments;

    if (segments.length === 2 && first === "videos" && second && TWITCH_VOD_ID_REGEX.test(second)) {
        return { kind: "media", platform: "twitch", contentType: "vod", mediaId: second };
    }

    if (segments.length === 1 && first && !TWITCH_NON_STREAM_PATHS.has(first.toLowerCase())) {
        return {
            kind: "media",
            platform: "twitch",
            contentType: "live",
            mediaId: first,
            channelName: first,
        };
    }

    return { kind: "page", platform: "twitch" };
}

function parseKickUrl(segments: readonly string[]): ParsedPlatformUrl {
    const [first, second, third] = segments;

    if (segments.length === 3 && second === "videos" && first && third) {
        return {
            kind: "media",
            platform: "kick",
            contentType: "vod",
            mediaId: third,
            channelName: first,
        };
    }

    if (segments.length === 1 && first && !KICK_NON_STREAM_PATHS.has(first.toLowerCase())) {
        return {
            kind: "media",
            platform: "kick",
            contentType: "live",
            mediaId: first,
            channelName: first,
        };
    }

    return { kind: "page", platform: "kick" };
}

function buildYoutubeVideoUrl(mediaId: string): string {
    return `https://youtube.com/watch?v=${mediaId}`;
}

function buildTwitchVideoUrl(mediaId: string, contentType?: VideoContentType): string {
    const isVod =
        contentType === undefined ? TWITCH_VOD_ID_REGEX.test(mediaId) : contentType === "vod";

    return isVod ? `https://www.twitch.tv/videos/${mediaId}` : `https://www.twitch.tv/${mediaId}`;
}

function buildKickVideoUrl(
    mediaId: string,
    contentType?: VideoContentType,
    channelName?: string,
): string {
    if (contentType === "live") {
        return `https://kick.com/${mediaId}`;
    }

    if (contentType === "vod") {
        return channelName
            ? `https://kick.com/${channelName}/videos/${mediaId}`
            : `https://kick.com/video/${mediaId}`;
    }

    if (channelName && channelName !== mediaId) {
        return `https://kick.com/${channelName}/videos/${mediaId}`;
    }

    return isKickVideoUuid(mediaId)
        ? `https://kick.com/video/${mediaId}`
        : `https://kick.com/${mediaId}`;
}

const PLATFORM_DESCRIPTORS: { readonly [P in PlatformId]: PlatformDescriptor<P> } = {
    youtube: {
        id: "youtube",
        displayName: "YouTube",
        hosts: ["www.youtube.com", "youtube.com"],
        parseUrl: parseYoutubeUrl,
        buildVideoUrl: buildYoutubeVideoUrl,
    },
    twitch: {
        id: "twitch",
        displayName: "Twitch",
        hosts: ["www.twitch.tv", "twitch.tv", "www.twitch.com", "twitch.com"],
        parseUrl: (_url, segments) => parseTwitchUrl(segments),
        buildVideoUrl: buildTwitchVideoUrl,
    },
    kick: {
        id: "kick",
        displayName: "Kick",
        hosts: ["www.kick.com", "kick.com"],
        parseUrl: (_url, segments) => parseKickUrl(segments),
        buildVideoUrl: buildKickVideoUrl,
    },
};

const HOST_TO_DESCRIPTOR = new Map<string, PlatformDescriptor>();
for (const platform of CONFIG.PLATFORMS) {
    const descriptor = PLATFORM_DESCRIPTORS[platform];
    for (const host of descriptor.hosts) {
        HOST_TO_DESCRIPTOR.set(host, descriptor);
    }
}

export const PLATFORM_MATCH_PATTERNS: string[] = CONFIG.PLATFORMS.flatMap((platform) =>
    PLATFORM_DESCRIPTORS[platform].hosts.map((host) => `*://${host}/*`),
);

export function getPlatformDisplayName(platform: PlatformId): string {
    return PLATFORM_DESCRIPTORS[platform].displayName;
}

export function buildPlatformVideoUrl(
    platform: PlatformId,
    mediaId: string,
    contentType?: VideoContentType,
    channelName?: string,
): string {
    return PLATFORM_DESCRIPTORS[platform].buildVideoUrl(mediaId, contentType, channelName);
}

export function parsePlatformUrl(url: string): ParsedPlatformUrl | undefined {
    const parsedUrl = toHttpUrl(url);
    if (!parsedUrl) return undefined;

    const descriptor = HOST_TO_DESCRIPTOR.get(parsedUrl.hostname);
    if (!descriptor) return undefined;

    const segments = parsedUrl.pathname.split("/").filter(Boolean);
    return descriptor.parseUrl(parsedUrl, segments);
}

export function extractYoutubePlaylistTarget(url: string): YoutubePlaylistTarget | undefined {
    const parsed = parsePlatformUrl(url);
    if (!parsed) return undefined;

    if (parsed.kind === "playlist") {
        return { playlistId: parsed.playlistId };
    }

    if (parsed.kind === "media" && parsed.platform === "youtube" && parsed.playlistId) {
        return {
            playlistId: parsed.playlistId,
            currentVideoId: parsed.mediaId,
            ...(parsed.playlistIndex !== undefined && { currentIndex: parsed.playlistIndex }),
        };
    }

    return undefined;
}

function toHttpUrl(url: string): URL | undefined {
    let parsedUrl: URL;
    try {
        parsedUrl = new URL(url);
    } catch {
        return undefined;
    }

    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        return undefined;
    }
    return parsedUrl;
}

const YOUTUBE_EMBED_HOSTS = new Set([
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "youtube-nocookie.com",
    "www.youtube-nocookie.com",
]);

function parseEmbeddedYoutube(
    url: URL,
    segments: readonly string[],
): ParsedPlatformMedia | undefined {
    const [first, second] = segments;
    let mediaId: string | undefined;

    if (url.hostname === "youtu.be") {
        mediaId = segments.length === 1 ? first : undefined;
    } else if (YOUTUBE_EMBED_HOSTS.has(url.hostname)) {
        if (segments.length === 2 && first === "embed") {
            mediaId = second;
        } else {
            const parsed = parseYoutubeUrl(url, segments);
            return parsed.kind === "media" ? parsed : undefined;
        }
    }

    if (mediaId && YOUTUBE_VIDEO_ID_REGEX.test(mediaId)) {
        return { kind: "media", platform: "youtube", mediaId, isShorts: false };
    }
    return undefined;
}

function parseEmbeddedTwitch(url: URL): ParsedPlatformMedia | undefined {
    if (url.hostname !== "player.twitch.tv") return undefined;

    const video = url.searchParams.get("video")?.replace(/^v/i, "");
    if (video && TWITCH_VOD_ID_REGEX.test(video)) {
        return { kind: "media", platform: "twitch", contentType: "vod", mediaId: video };
    }

    const channel = url.searchParams.get("channel")?.trim();
    if (channel && !channel.includes("/") && !TWITCH_NON_STREAM_PATHS.has(channel.toLowerCase())) {
        return {
            kind: "media",
            platform: "twitch",
            contentType: "live",
            mediaId: channel,
            channelName: channel,
        };
    }
    return undefined;
}

function parseEmbeddedKick(url: URL, segments: readonly string[]): ParsedPlatformMedia | undefined {
    const [first, second] = segments;
    const isPlayerHost = url.hostname === "player.kick.com";

    if (segments.length === 2 && first === "video" && second && isKickVideoUuid(second)) {
        if (!isPlayerHost && !PLATFORM_DESCRIPTORS.kick.hosts.includes(url.hostname)) {
            return undefined;
        }
        return {
            kind: "media",
            platform: "kick",
            contentType: "vod",
            mediaId: second,
            channelName: "",
        };
    }

    if (!isPlayerHost) return undefined;
    const parsed = parseKickUrl(segments);
    return parsed.kind === "media" ? parsed : undefined;
}

function toCanonicalMediaUrl(media: ParsedPlatformMedia): string {
    switch (media.platform) {
        case "youtube":
            return buildPlatformVideoUrl("youtube", media.mediaId);
        case "twitch":
            return buildPlatformVideoUrl("twitch", media.mediaId, media.contentType);
        case "kick":
            return buildPlatformVideoUrl(
                "kick",
                media.mediaId,
                media.contentType,
                media.channelName,
            );
        default: {
            const exhaustive: never = media;
            return exhaustive;
        }
    }
}

export function parseEmbeddedPlatformUrl(
    url: string,
): { parsed: ParsedPlatformMedia; canonicalUrl: string } | undefined {
    const parsedUrl = toHttpUrl(url);
    if (!parsedUrl) return undefined;

    const topLevel = parsePlatformUrl(url);
    const segments = parsedUrl.pathname.split("/").filter(Boolean);
    const parsed =
        topLevel?.kind === "media"
            ? topLevel
            : (parseEmbeddedYoutube(parsedUrl, segments) ??
              parseEmbeddedTwitch(parsedUrl) ??
              parseEmbeddedKick(parsedUrl, segments));

    return parsed ? { parsed, canonicalUrl: toCanonicalMediaUrl(parsed) } : undefined;
}

function isVideoKey(value: string): value is VideoKey {
    const sep = value.indexOf(":");
    if (sep <= 0 || sep === value.length - 1) return false;
    return isPlatformId(value.slice(0, sep));
}

export function toVideoKey(platform: PlatformId, mediaId: string): VideoKey {
    const key = `${platform}:${mediaId}`;
    if (!isVideoKey(key)) {
        throw new Error(`Invalid video key: ${key}`);
    }
    return key;
}

export function parseVideoKey(videoKey: VideoKey): { platform: PlatformId; mediaId: string } {
    const sep = videoKey.indexOf(":");
    const platform = videoKey.slice(0, sep);
    const mediaId = videoKey.slice(sep + 1);
    if (!isPlatformId(platform) || mediaId.length === 0) {
        throw new Error(`Invalid video key: ${videoKey}`);
    }
    return { platform, mediaId };
}
