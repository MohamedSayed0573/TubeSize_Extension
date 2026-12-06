import type {
    MediaEstimate,
    PlaylistFormatTier,
    VodMediaEstimate,
} from "@app-types/platforms.types";
import type { YoutubeContinuationRequest } from "@app-types/types";
import type { CachedPlaylistManifestItem } from "@lib/mediaCache";
import { MediaEstimateError } from "@lib/mediaEstimateError";
import { fetchBoundedText } from "@lib/mediaFetch";
import { estimateYoutube, extractJsonObject } from "@lib/youtube";

export const DEFAULT_MAX_PLAYLIST_ITEMS = 200;
const MAX_PLAYLIST_HTML_BYTES = 8 * 1024 * 1024;
const YOUTUBE_VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const YT_INITIAL_DATA_REGEX =
    /(?:var\s+ytInitialData|window\[(?:'|")ytInitialData(?:'|")\]|\bytInitialData)\s*=\s*\{/g;
const YTCFG_SET_REGEX = /ytcfg\.set\s*\(\s*\{/g;
const SIGN_IN_ALERT_REGEX = /\b(?:sign in|log in|login)\b|تسجيل الدخول/i;
const PRIVATE_ALERT_REGEX = /\b(?:private playlist|playlist is private|restricted)\b|قائمة خاصة/i;

export type PlaylistPage = {
    title?: string;
    items: CachedPlaylistManifestItem[];
    continuationToken?: string;
    innertubeKey?: string;
    clientVersion?: string;
    visitorData?: string;
};

export type YoutubePlaylistSourcePort = {
    fetchFirstPage(
        playlistId: string,
        options: { html?: string; signal: AbortSignal },
    ): Promise<PlaylistPage>;
    fetchContinuationPage(
        continuation: YoutubeContinuationRequest,
        options: { signal: AbortSignal; tabId?: number },
    ): Promise<PlaylistPage>;
    estimateVideo(
        mediaId: string,
        options: { av1Supported?: boolean; signal: AbortSignal },
    ): Promise<MediaEstimate>;
};

export type LiveYoutubePlaylistSourceOptions = {
    fetchContinuationJson?: (
        continuation: YoutubeContinuationRequest,
        tabId?: number,
    ) => Promise<unknown>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getPath(root: unknown, ...keys: string[]): unknown {
    let cur: unknown = root;
    for (const key of keys) {
        if (!isRecord(cur)) return undefined;
        cur = cur[key];
    }
    return cur;
}

function asString(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    return trimmed || undefined;
}

function addSaturatingBytes(current: number, delta: number): number {
    const base =
        Number.isFinite(current) && current > 0 ? Math.min(current, Number.MAX_SAFE_INTEGER) : 0;
    if (!Number.isFinite(delta) || delta <= 0) return base;
    const remaining = Number.MAX_SAFE_INTEGER - base;
    return delta >= remaining ? Number.MAX_SAFE_INTEGER : base + delta;
}

function extractText(value: unknown): string | undefined {
    const direct = asString(value);
    if (direct) return direct;
    if (!isRecord(value)) return undefined;
    const simple = asString(value.simpleText);
    if (simple) return simple;
    if (Array.isArray(value.runs)) {
        const joined = value.runs
            .map((part) => (isRecord(part) && typeof part.text === "string" ? part.text : ""))
            .join("")
            .trim();
        return joined || undefined;
    }
    return undefined;
}

function parsePlaylistEntries(
    rawContents: unknown,
    expectedPlaylistId?: string,
): {
    items: CachedPlaylistManifestItem[];
    continuationToken?: string;
    playlistIdMismatch?: boolean;
} {
    if (!Array.isArray(rawContents)) return { items: [] };

    const items: CachedPlaylistManifestItem[] = [];
    let continuationToken: string | undefined;
    let playlistIdMismatch = false;

    for (const rawEntry of rawContents) {
        if (!isRecord(rawEntry)) continue;

        const renderer = isRecord(rawEntry.playlistVideoRenderer)
            ? rawEntry.playlistVideoRenderer
            : undefined;
        const rendererId = asString(renderer?.videoId);
        if (renderer && rendererId && YOUTUBE_VIDEO_ID_REGEX.test(rendererId)) {
            const overlays = Array.isArray(renderer.thumbnailOverlays)
                ? renderer.thumbnailOverlays
                : [];
            const isLive = overlays.some((overlay) => {
                const style = asString(
                    getPath(overlay, "thumbnailOverlayTimeStatusRenderer", "style"),
                );
                return style === "LIVE" || style === "UPCOMING";
            });
            items.push({
                videoId: rendererId,
                ...(renderer.isPlayable === false && { isPlayable: false }),
                ...(isLive && { isLive: true }),
            });
            continue;
        }

        const lockup = isRecord(rawEntry.lockupViewModel) ? rawEntry.lockupViewModel : undefined;
        if (lockup) {
            const watchEndpoint = getPath(
                lockup,
                "rendererContext",
                "commandContext",
                "onTap",
                "innertubeCommand",
                "watchEndpoint",
            );
            const endpointPlaylistId = asString(getPath(watchEndpoint, "playlistId"));
            if (
                expectedPlaylistId &&
                endpointPlaylistId &&
                endpointPlaylistId !== expectedPlaylistId
            ) {
                playlistIdMismatch = true;
                continue;
            }

            const videoId =
                asString(lockup.contentId) ?? asString(getPath(watchEndpoint, "videoId"));
            const contentType = lockup.contentType;
            const isVideoLockup =
                contentType == null || contentType === "LOCKUP_CONTENT_TYPE_VIDEO";

            if (isVideoLockup && videoId && YOUTUBE_VIDEO_ID_REGEX.test(videoId)) {
                const overlays = getPath(lockup, "contentImage", "thumbnailViewModel", "overlays");
                const isLive =
                    Array.isArray(overlays) &&
                    overlays.some((overlay) => {
                        const badges = getPath(
                            overlay,
                            "thumbnailBottomOverlayViewModel",
                            "badges",
                        );
                        return (
                            Array.isArray(badges) &&
                            badges.some((badge) => {
                                const style =
                                    asString(
                                        getPath(badge, "thumbnailBadgeViewModel", "badgeStyle"),
                                    ) ?? "";
                                return style.includes("LIVE") || style.includes("UPCOMING");
                            })
                        );
                    });
                items.push({ videoId, ...(isLive && { isLive: true }) });
                continue;
            }
        }

        const token =
            asString(
                getPath(
                    rawEntry,
                    "continuationItemRenderer",
                    "continuationEndpoint",
                    "continuationCommand",
                    "token",
                ),
            ) ??
            asString(
                getPath(
                    rawEntry,
                    "continuationItemViewModel",
                    "continuationCommand",
                    "innertubeCommand",
                    "continuationCommand",
                    "token",
                ),
            );
        if (token && !continuationToken) {
            continuationToken = token;
        }
    }

    return {
        items,
        ...(continuationToken !== undefined && { continuationToken }),
        ...(playlistIdMismatch && { playlistIdMismatch: true }),
    };
}

function findItemSectionContents(root: Record<string, unknown>): unknown[] {
    const tabs = getPath(root, "contents", "twoColumnBrowseResultsRenderer", "tabs");
    if (!Array.isArray(tabs)) return [];

    const candidates: unknown[] = [];
    for (const tab of tabs) {
        const sections = getPath(tab, "tabRenderer", "content", "sectionListRenderer", "contents");
        if (!Array.isArray(sections)) continue;
        for (const section of sections) {
            const contents = getPath(section, "itemSectionRenderer", "contents");
            if (Array.isArray(contents)) candidates.push(contents);
        }
    }
    return candidates;
}

function findNestedObjectByKey(
    root: unknown,
    targetKey: string,
    maxDepth = 12,
): Record<string, unknown> | undefined {
    if (maxDepth < 0 || root === null || typeof root !== "object") return undefined;

    if (Array.isArray(root)) {
        for (const item of root) {
            const found = findNestedObjectByKey(item, targetKey, maxDepth - 1);
            if (found) return found;
        }
        return undefined;
    }

    if (!isRecord(root)) return undefined;
    const direct = root[targetKey];
    if (isRecord(direct)) return direct;

    for (const value of Object.values(root)) {
        if (value !== null && typeof value === "object") {
            const found = findNestedObjectByKey(value, targetKey, maxDepth - 1);
            if (found) return found;
        }
    }
    return undefined;
}

function extractPlaylistTitle(root: Record<string, unknown>): string | undefined {
    return (
        extractText(getPath(root, "metadata", "playlistMetadataRenderer", "title")) ??
        extractText(getPath(root, "header", "playlistHeaderRenderer", "title")) ??
        extractText(getPath(root, "header", "pageHeaderRenderer", "pageTitle")) ??
        extractText(getPath(root, "microformat", "microformatDataRenderer", "title"))
    );
}

function classifyPlaylistAlerts(root: Record<string, unknown>): MediaEstimateError | undefined {
    if (!Array.isArray(root.alerts)) return undefined;

    const messages: string[] = [];
    for (const alert of root.alerts) {
        if (!isRecord(alert)) continue;
        const text =
            extractText(getPath(alert, "alertRenderer", "text")) ??
            extractText(getPath(alert, "alertWithButtonRenderer", "text"));
        if (text) messages.push(text);
    }

    if (messages.length === 0) return undefined;
    const detail = messages.join(" — ");

    if (SIGN_IN_ALERT_REGEX.test(detail)) {
        return new MediaEstimateError("sign_in_required", detail);
    }
    if (PRIVATE_ALERT_REGEX.test(detail)) {
        return new MediaEstimateError("restricted_content", detail);
    }
    return new MediaEstimateError("unavailable", detail);
}

function extractYtCfgFromHtml(html: string): {
    innertubeKey?: string;
    clientVersion?: string;
    visitorData?: string;
} {
    let innertubeKey: string | undefined;
    let clientVersion: string | undefined;
    let visitorData: string | undefined;

    for (const match of html.matchAll(YTCFG_SET_REGEX)) {
        const jsonText = extractJsonObject(html, match.index + match[0].length - 1);
        if (!jsonText) continue;
        try {
            const parsed: unknown = JSON.parse(jsonText);
            if (!isRecord(parsed)) continue;
            innertubeKey ??= asString(parsed.INNERTUBE_API_KEY);
            clientVersion ??= asString(parsed.INNERTUBE_CLIENT_VERSION);
            visitorData ??= asString(parsed.VISITOR_DATA);
        } catch {
            // Ignore malformed ytcfg blocks and continue scanning.
        }
    }

    return {
        ...(innertubeKey !== undefined && { innertubeKey }),
        ...(clientVersion !== undefined && { clientVersion }),
        ...(visitorData !== undefined && { visitorData }),
    };
}

export function parseYoutubePlaylistHtml(html: string, playlistId: string): PlaylistPage {
    let alertError: MediaEstimateError | undefined;
    let lastError: Error | undefined;
    const ytcfg = extractYtCfgFromHtml(html);

    for (const match of html.matchAll(YT_INITIAL_DATA_REGEX)) {
        const jsonText = extractJsonObject(html, match.index + match[0].length - 1);
        if (!jsonText) continue;

        try {
            const parsed: unknown = JSON.parse(jsonText);
            if (!isRecord(parsed)) continue;

            const title = extractPlaylistTitle(parsed);
            const listRenderer = findNestedObjectByKey(parsed, "playlistVideoListRenderer");
            if (listRenderer) {
                const candidatePlaylistId = asString(listRenderer.playlistId);
                if (candidatePlaylistId && candidatePlaylistId !== playlistId) {
                    lastError = new Error("Playlist ID mismatch in ytInitialData");
                    continue;
                }

                const { items, continuationToken } = parsePlaylistEntries(listRenderer.contents);
                if (items.length === 0) {
                    const classifiedAlert = classifyPlaylistAlerts(parsed);
                    if (classifiedAlert) {
                        alertError = classifiedAlert;
                        continue;
                    }
                }

                return {
                    ...(title !== undefined && { title }),
                    ...ytcfg,
                    items,
                    ...(continuationToken !== undefined && { continuationToken }),
                };
            }

            for (const sectionItems of findItemSectionContents(parsed)) {
                const { items, continuationToken, playlistIdMismatch } = parsePlaylistEntries(
                    sectionItems,
                    playlistId,
                );
                if (items.length > 0) {
                    return {
                        ...(title !== undefined && { title }),
                        ...ytcfg,
                        items,
                        ...(continuationToken !== undefined && { continuationToken }),
                    };
                }
                if (playlistIdMismatch) {
                    lastError = new Error("Playlist ID mismatch in ytInitialData");
                }
            }

            const classifiedAlert = classifyPlaylistAlerts(parsed);
            if (classifiedAlert) alertError = classifiedAlert;
        } catch (err) {
            lastError = err instanceof Error ? err : new Error(String(err));
        }
    }

    if (alertError) throw alertError;
    throw new MediaEstimateError(
        "unavailable",
        lastError?.message ?? "Could not extract YouTube playlist data",
    );
}

export function parseYoutubePlaylistContinuation(data: unknown): PlaylistPage {
    if (!isRecord(data)) return { items: [] };

    const actions = [
        ...(Array.isArray(data.onResponseReceivedActions) ? data.onResponseReceivedActions : []),
        ...(Array.isArray(data.onResponseReceivedEndpoints)
            ? data.onResponseReceivedEndpoints
            : []),
    ];

    const items: CachedPlaylistManifestItem[] = [];
    let continuationToken: string | undefined;

    for (const action of actions) {
        const continuationItems = getPath(
            action,
            "appendContinuationItemsAction",
            "continuationItems",
        );
        if (!Array.isArray(continuationItems)) continue;
        const parsed = parsePlaylistEntries(continuationItems);
        items.push(...parsed.items);
        if (parsed.continuationToken && !continuationToken) {
            continuationToken = parsed.continuationToken;
        }
    }

    return {
        items,
        ...(continuationToken !== undefined && { continuationToken }),
    };
}

export type AggregatedPlaylistFormats = {
    estimatedCount: number;
    durationSeconds: number;
    hasAudio: boolean;
    formats: PlaylistFormatTier[];
};

export function aggregatePlaylistFormats(
    items: readonly CachedPlaylistManifestItem[],
    estimatesByVideoId: ReadonlyMap<string, VodMediaEstimate>,
): AggregatedPlaylistFormats {
    let estimatedCount = 0;
    let totalDurationSeconds = 0;
    let hasAudio = false;
    const tiersByResolution = new Map<number, PlaylistFormatTier>();

    for (const item of items) {
        const estimate = estimatesByVideoId.get(item.videoId);
        if (!estimate || estimate.formats.length === 0) continue;

        const vodDuration =
            Number.isFinite(estimate.durationSeconds) && estimate.durationSeconds > 0
                ? estimate.durationSeconds
                : 0;
        const vodAudioBytes =
            estimate.audio &&
            Number.isFinite(estimate.audio.sizeBytes) &&
            estimate.audio.sizeBytes > 0
                ? estimate.audio.sizeBytes
                : 0;

        let addedAnyFormat = false;
        const seenResolutions = new Set<number>();

        for (const format of estimate.formats) {
            if (
                format.resolution <= 0 ||
                !Number.isFinite(format.sizeBytes) ||
                format.sizeBytes <= 0 ||
                seenResolutions.has(format.resolution)
            ) {
                continue;
            }
            seenResolutions.add(format.resolution);
            addedAnyFormat = true;

            const existing = tiersByResolution.get(format.resolution);
            if (existing) {
                existing.videoCount += 1;
                existing.videoSizeBytes = addSaturatingBytes(
                    existing.videoSizeBytes,
                    format.sizeBytes,
                );
                existing.audioSizeBytes = addSaturatingBytes(
                    existing.audioSizeBytes,
                    vodAudioBytes,
                );
                existing.durationSeconds += vodDuration;
            } else {
                tiersByResolution.set(format.resolution, {
                    resolution: format.resolution,
                    videoCount: 1,
                    videoSizeBytes: addSaturatingBytes(0, format.sizeBytes),
                    audioSizeBytes: addSaturatingBytes(0, vodAudioBytes),
                    durationSeconds: vodDuration,
                });
            }
        }

        if (addedAnyFormat) {
            estimatedCount += 1;
            totalDurationSeconds += vodDuration;
            if (vodAudioBytes > 0) hasAudio = true;
        }
    }

    return {
        estimatedCount,
        durationSeconds: totalDurationSeconds,
        hasAudio,
        formats: [...tiersByResolution.values()].toSorted((a, b) => b.resolution - a.resolution),
    };
}

export function createLiveYoutubePlaylistSource(
    options?: LiveYoutubePlaylistSourceOptions,
): YoutubePlaylistSourcePort {
    return {
        async fetchFirstPage(playlistId, { html, signal }) {
            if (html) {
                try {
                    const parsed = parseYoutubePlaylistHtml(html, playlistId);
                    const hasContinuationAuth =
                        !parsed.continuationToken ||
                        Boolean(parsed.innertubeKey && parsed.clientVersion);
                    if (parsed.items.length > 0 && hasContinuationAuth) return parsed;
                } catch {
                    // Fall back to fetching the canonical playlist URL.
                }
            }

            if (signal.aborted) {
                throw new MediaEstimateError("network_error", "Playlist request aborted");
            }

            const url = `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`;
            const { text } = await fetchBoundedText(url, {
                maxBytes: MAX_PLAYLIST_HTML_BYTES,
                init: {
                    method: "GET",
                    credentials: "include",
                    headers: { "Accept-Language": "en-US,en;q=0.9" },
                },
                fetchErrorPrefix: "YouTube playlist fetch",
                readErrorPrefix: "YouTube playlist read",
                notFoundCode: "unavailable",
                forbiddenCode: "restricted_content",
            });

            return parseYoutubePlaylistHtml(text, playlistId);
        },

        async fetchContinuationPage(continuation, { signal, tabId }) {
            if (signal.aborted) {
                throw new MediaEstimateError("network_error", "Playlist continuation aborted");
            }

            const proxiedJson = await options?.fetchContinuationJson?.(continuation, tabId);
            if (proxiedJson === undefined) {
                throw new MediaEstimateError(
                    "unavailable",
                    "No YouTube tab available for pagination",
                );
            }

            return parseYoutubePlaylistContinuation(proxiedJson);
        },

        estimateVideo(mediaId, { av1Supported }) {
            return estimateYoutube(
                { kind: "media", platform: "youtube", mediaId, isShorts: false },
                { av1Supported },
            );
        },
    };
}
