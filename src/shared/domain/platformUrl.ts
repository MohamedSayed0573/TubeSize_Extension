import type { PlatformId, VideoContentType, VideoKey } from "@app-types/types";
import CONFIG from "@shared/utils/constants";

export type ParsedYoutubeMedia = {
    kind: "media";
    platform: "youtube";
    mediaId: string;
    isShorts: boolean;
};

export type ParsedYoutubePlaylist = {
    kind: "playlist";
    platform: "youtube";
    playlistId: string;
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
          channelName?: string;
      }
    | {
          kind: "media";
          platform: "kick";
          contentType: "live";
          mediaId: string;
          channelName: string;
      };

type PlatformMediaMap = {
    youtube: ParsedYoutubeMedia;
    twitch: ParsedTwitchMedia;
    kick: ParsedKickMedia;
};

type PlatformNonMediaUrlMap = {
    youtube: { kind: "page"; platform: "youtube" } | ParsedYoutubePlaylist;
    twitch: { kind: "page"; platform: "twitch" };
    kick: { kind: "page"; platform: "kick" };
};

type PlatformUrl<P extends PlatformId> = PlatformMediaMap[P] | PlatformNonMediaUrlMap[P];

export type ParsedPlatformMedia = PlatformMediaMap[PlatformId];
export type ParsedPlatformUrl = PlatformUrl<PlatformId>;
export type ParsedPlatformPlaylist = Extract<ParsedPlatformUrl, { kind: "playlist" }>;

export type ParsedPlatformMediaMatch = {
    parsed: ParsedPlatformMedia;
    canonicalUrl: string;
};

type PlatformDescriptor<P extends PlatformId> = {
    readonly id: P;
    readonly displayName: string;
    readonly hosts: readonly string[];
    readonly embedHosts: readonly string[];
    readonly parseUrl: (url: URL, segments: readonly string[]) => PlatformUrl<P>;
    readonly parseEmbeddedUrl: (
        url: URL,
        segments: readonly string[],
    ) => PlatformMediaMap[P] | undefined;
    readonly buildVideoUrl: (
        mediaId: string,
        contentType?: VideoContentType,
        channelName?: string,
    ) => string;
    readonly buildCanonicalUrl: (media: PlatformMediaMap[P]) => string;
};

type RegisteredPlatformDescriptor<P extends PlatformId = PlatformId> = {
    readonly id: P;
    readonly displayName: string;
    readonly hosts: readonly string[];
    readonly embedHosts: readonly string[];
    readonly parseUrl: (url: URL, segments: readonly string[]) => PlatformUrl<P>;
    readonly parseMedia: (
        url: URL,
        segments: readonly string[],
    ) => ParsedPlatformMediaMatch | undefined;
    readonly parseEmbeddedMedia: (
        url: URL,
        segments: readonly string[],
    ) => ParsedPlatformMediaMatch | undefined;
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
    "login",
    "signup",
    "activate",
    "subscriptions",
    "inventory",
    "wallet",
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
    "categories",
    "community-guidelines",
    "privacy-policy",
    "terms-of-service",
    "dmca-policy",
]);

const YOUTUBE_VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const YOUTUBE_PLAYLIST_ID_REGEX = /^(?!RD)[a-zA-Z0-9_-]{2,}$/i;
const TWITCH_VOD_ID_REGEX = /^[0-9]+$/;
const TWITCH_LOGIN_REGEX = /^[a-zA-Z0-9_]{1,25}$/;
const KICK_VIDEO_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isPlatformId(value: unknown): value is PlatformId {
    return typeof value === "string" && PLATFORM_IDS.has(value);
}

export function isKickVideoUuid(value: string): boolean {
    return KICK_VIDEO_UUID_REGEX.test(value);
}

export function isTwitchLogin(value: string | null | undefined): value is string {
    return typeof value === "string" && TWITCH_LOGIN_REGEX.test(value);
}

/** Twitch logins are canonically lowercase, so `Shroud` and `shroud` share one VideoKey. */
function parseTwitchLiveChannel(candidate: string | undefined): ParsedTwitchMedia | undefined {
    if (!isTwitchLogin(candidate)) return undefined;
    const channelName = candidate.toLowerCase();
    if (TWITCH_NON_STREAM_PATHS.has(channelName)) return undefined;
    return {
        kind: "media",
        platform: "twitch",
        contentType: "live",
        mediaId: channelName,
        channelName,
    };
}

function parseYoutubeUrl(parsedUrl: URL, segments: readonly string[]): PlatformUrl<"youtube"> {
    const [first, second] = segments;

    if (segments.length === 1 && first === "playlist") {
        const list = parsedUrl.searchParams.get("list");
        return list && YOUTUBE_PLAYLIST_ID_REGEX.test(list)
            ? { kind: "playlist", platform: "youtube", playlistId: list }
            : { kind: "page", platform: "youtube" };
    }

    let mediaId: string | null | undefined;
    let isShorts = false;

    if (segments.length === 1 && first === "watch") {
        mediaId = parsedUrl.searchParams.get("v");
    } else if (segments.length === 2 && first === "shorts") {
        mediaId = second;
        isShorts = true;
    } else if (segments.length === 2 && first === "live") {
        mediaId = second;
    }

    if (mediaId && YOUTUBE_VIDEO_ID_REGEX.test(mediaId)) {
        return { kind: "media", platform: "youtube", mediaId, isShorts };
    }

    return { kind: "page", platform: "youtube" };
}

function parseTwitchUrl(segments: readonly string[]): PlatformUrl<"twitch"> {
    const [first, second] = segments;

    if (segments.length === 2 && first === "videos" && second && TWITCH_VOD_ID_REGEX.test(second)) {
        return { kind: "media", platform: "twitch", contentType: "vod", mediaId: second };
    }

    const live = segments.length === 1 ? parseTwitchLiveChannel(first) : undefined;
    return live ?? { kind: "page", platform: "twitch" };
}

function parseKickUrl(segments: readonly string[]): PlatformUrl<"kick"> {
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

    if (segments.length === 2 && first === "video" && second && isKickVideoUuid(second)) {
        return {
            kind: "media",
            platform: "kick",
            contentType: "vod",
            mediaId: second,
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

function parseEmbeddedYoutube(
    url: URL,
    segments: readonly string[],
): ParsedYoutubeMedia | undefined {
    const [first, second] = segments;

    if (url.hostname === "youtu.be") {
        return segments.length === 1 && first && YOUTUBE_VIDEO_ID_REGEX.test(first)
            ? { kind: "media", platform: "youtube", mediaId: first, isShorts: false }
            : undefined;
    }

    if (segments.length === 2 && first === "embed") {
        return second && YOUTUBE_VIDEO_ID_REGEX.test(second)
            ? { kind: "media", platform: "youtube", mediaId: second, isShorts: false }
            : undefined;
    }

    const parsed = parseYoutubeUrl(url, segments);
    return parsed.kind === "media" ? parsed : undefined;
}

function parseEmbeddedTwitch(url: URL): ParsedTwitchMedia | undefined {
    const video = url.searchParams.get("video")?.replace(/^v/i, "");
    if (video && TWITCH_VOD_ID_REGEX.test(video)) {
        return { kind: "media", platform: "twitch", contentType: "vod", mediaId: video };
    }

    return parseTwitchLiveChannel(url.searchParams.get("channel")?.trim());
}

function parseEmbeddedKick(segments: readonly string[]): ParsedKickMedia | undefined {
    const parsed = parseKickUrl(segments);
    return parsed.kind === "media" ? parsed : undefined;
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

function definePlatformDescriptor<P extends PlatformId>(
    descriptor: PlatformDescriptor<P>,
): RegisteredPlatformDescriptor<P> {
    return {
        id: descriptor.id,
        displayName: descriptor.displayName,
        hosts: descriptor.hosts,
        embedHosts: descriptor.embedHosts,
        parseUrl: descriptor.parseUrl,
        parseMedia(url, segments) {
            const parsed = descriptor.parseUrl(url, segments);
            return parsed.kind === "media"
                ? { parsed, canonicalUrl: descriptor.buildCanonicalUrl(parsed) }
                : undefined;
        },
        parseEmbeddedMedia(url, segments) {
            const parsed = descriptor.parseEmbeddedUrl(url, segments);
            return parsed
                ? { parsed, canonicalUrl: descriptor.buildCanonicalUrl(parsed) }
                : undefined;
        },
        buildVideoUrl: descriptor.buildVideoUrl,
    };
}

const PLATFORM_DESCRIPTORS: { readonly [P in PlatformId]: RegisteredPlatformDescriptor<P> } = {
    youtube: definePlatformDescriptor({
        id: "youtube",
        displayName: "YouTube",
        hosts: ["www.youtube.com", "youtube.com"],
        embedHosts: [
            "www.youtube.com",
            "youtube.com",
            "m.youtube.com",
            "youtube-nocookie.com",
            "www.youtube-nocookie.com",
            "youtu.be",
        ],
        parseUrl: parseYoutubeUrl,
        parseEmbeddedUrl: parseEmbeddedYoutube,
        buildVideoUrl: buildYoutubeVideoUrl,
        buildCanonicalUrl: (media) => buildYoutubeVideoUrl(media.mediaId),
    }),
    twitch: definePlatformDescriptor({
        id: "twitch",
        displayName: "Twitch",
        hosts: ["www.twitch.tv", "twitch.tv", "www.twitch.com", "twitch.com"],
        embedHosts: ["player.twitch.tv"],
        parseUrl: (_url, segments) => parseTwitchUrl(segments),
        parseEmbeddedUrl: (url) => parseEmbeddedTwitch(url),
        buildVideoUrl: buildTwitchVideoUrl,
        buildCanonicalUrl: (media) => buildTwitchVideoUrl(media.mediaId, media.contentType),
    }),
    kick: definePlatformDescriptor({
        id: "kick",
        displayName: "Kick",
        hosts: ["www.kick.com", "kick.com"],
        embedHosts: ["player.kick.com"],
        parseUrl: (_url, segments) => parseKickUrl(segments),
        parseEmbeddedUrl: (_url, segments) => parseEmbeddedKick(segments),
        buildVideoUrl: buildKickVideoUrl,
        buildCanonicalUrl: (media) =>
            buildKickVideoUrl(media.mediaId, media.contentType, media.channelName),
    }),
};

const HOST_TO_DESCRIPTOR = new Map<string, RegisteredPlatformDescriptor>();
const EMBED_HOST_TO_DESCRIPTOR = new Map<string, RegisteredPlatformDescriptor>();
for (const platform of CONFIG.PLATFORMS) {
    const descriptor = PLATFORM_DESCRIPTORS[platform];
    for (const host of descriptor.hosts) {
        HOST_TO_DESCRIPTOR.set(host, descriptor);
    }
    for (const host of descriptor.embedHosts) {
        EMBED_HOST_TO_DESCRIPTOR.set(host, descriptor);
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

export function parsePlatformUrl(url: string): ParsedPlatformUrl | undefined {
    const parsedUrl = toHttpUrl(url);
    if (!parsedUrl) return undefined;

    const descriptor = HOST_TO_DESCRIPTOR.get(parsedUrl.hostname);
    if (!descriptor) return undefined;

    const segments = parsedUrl.pathname.split("/").filter(Boolean);
    return descriptor.parseUrl(parsedUrl, segments);
}

/**
 * Single-pass media URL parser performing one `new URL()`, one pathname split,
 * and host-map lookups. When `includeEmbeds` is true, also accepts embed hosts.
 */
export function parsePlatformMediaUrl(
    url: string,
    options?: { includeEmbeds?: boolean },
): ParsedPlatformMediaMatch | undefined {
    const parsedUrl = toHttpUrl(url);
    if (!parsedUrl) return undefined;

    const descriptor = HOST_TO_DESCRIPTOR.get(parsedUrl.hostname);
    const embedDescriptor = options?.includeEmbeds
        ? EMBED_HOST_TO_DESCRIPTOR.get(parsedUrl.hostname)
        : undefined;
    if (!descriptor && !embedDescriptor) return undefined;

    const segments = parsedUrl.pathname.split("/").filter(Boolean);
    return (
        descriptor?.parseMedia(parsedUrl, segments) ??
        embedDescriptor?.parseEmbeddedMedia(parsedUrl, segments)
    );
}

export function parseEmbeddedPlatformUrl(url: string): ParsedPlatformMediaMatch | undefined {
    return parsePlatformMediaUrl(url, { includeEmbeds: true });
}

export function extractYoutubePlaylistId(url: string): string | undefined {
    const parsed = parsePlatformUrl(url);
    return parsed?.kind === "playlist" ? parsed.playlistId : undefined;
}

export function isVideoKey(value: string): value is VideoKey {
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
