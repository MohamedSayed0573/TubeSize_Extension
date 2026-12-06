import type {
    AudioCodec,
    AudioStreamInfo,
    MediaEstimate,
    PlaylistBucket,
    VodMediaEstimate,
    VodMediaFormat,
} from "@app-types/platforms.types";
import type { VideoKey } from "@app-types/types";
import type { CachedPlaylistManifestItem } from "@lib/mediaCache";
import { MediaEstimateError } from "@lib/mediaEstimateError";
import { classifyFetchFailure, fetchBoundedText, readResponseJson } from "@lib/mediaFetch";
import { toVideoKey } from "@lib/platformUrl";
import { fetchAndRetry } from "@lib/utils";
import { estimateYoutube, extractJsonObject } from "@lib/youtube";
import { z } from "zod";

export const DEFAULT_MAX_PLAYLIST_ITEMS = 200;
const MAX_PLAYLIST_HTML_BYTES = 8 * 1024 * 1024;
const WATCHED_PERCENT_THRESHOLD = 90;
const YOUTUBE_VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const YT_INITIAL_DATA_REGEX =
    /(?:var\s+ytInitialData|window\[(?:'|")ytInitialData(?:'|")\]|\bytInitialData)\s*=\s*\{/g;
const YTCFG_SET_REGEX = /ytcfg\.set\s*\(\s*\{/g;

const SIGN_IN_ALERT_REGEX = /\b(?:sign in|log in|login)\b|تسجيل الدخول/i;
const PRIVATE_ALERT_REGEX = /\b(?:private playlist|playlist is private|restricted)\b|قائمة خاصة/i;
const UNAVAILABLE_ALERT_REGEX =
    /\b(?:does not exist|not exist|not found|unavailable|removed|deleted)\b|غير متاح/i;

export type PlaylistPage = {
    title?: string;
    channelName?: string;
    thumbnailUrl?: string;
    declaredTotal?: number;
    items: CachedPlaylistManifestItem[];
    continuationToken?: string;
    innertubeKey?: string;
    clientVersion?: string;
    visitorData?: string;
};

type PlaylistContinuationRequest = {
    token: string;
    innertubeKey: string;
    clientVersion: string;
    visitorData?: string;
};

export type YoutubePlaylistSourcePort = {
    fetchFirstPage(
        playlistId: string,
        options: { html?: string; signal: AbortSignal },
    ): Promise<PlaylistPage>;
    fetchContinuationPage(
        continuation: PlaylistContinuationRequest,
        signal: AbortSignal,
    ): Promise<PlaylistPage>;
    estimateVideo(
        mediaId: string,
        options: { av1Supported?: boolean; signal: AbortSignal },
    ): Promise<MediaEstimate>;
};

const ytTextRunSchema = z.object({
    simpleText: z.string().nullish(),
    runs: z.array(z.object({ text: z.string().nullish() })).nullish(),
});

const ytThumbnailOverlaySchema = z.object({
    thumbnailOverlayResumePlaybackRenderer: z
        .object({
            percentDurationWatched: z.number().nullish(),
        })
        .nullish(),
    thumbnailOverlayTimeStatusRenderer: z
        .object({
            style: z.string().nullish(),
        })
        .nullish(),
});

const ytPlaylistVideoRendererSchema = z.object({
    videoId: z.string().nullish(),
    isPlayable: z.boolean().nullish(),
    thumbnailOverlays: z.array(ytThumbnailOverlaySchema).nullish(),
});

const ytContinuationItemRendererSchema = z.object({
    continuationEndpoint: z
        .object({
            continuationCommand: z
                .object({
                    token: z.string().nullish(),
                })
                .nullish(),
        })
        .nullish(),
});

const ytContinuationItemViewModelSchema = z.object({
    continuationCommand: z
        .object({
            innertubeCommand: z
                .object({
                    continuationCommand: z
                        .object({
                            token: z.string().nullish(),
                        })
                        .nullish(),
                })
                .nullish(),
        })
        .nullish(),
});

const ytLockupOverlaySchema = z.object({
    thumbnailBottomOverlayViewModel: z
        .object({
            progressBar: z
                .object({
                    thumbnailOverlayProgressBarViewModel: z
                        .object({
                            startPercent: z.number().nullish(),
                        })
                        .nullish(),
                })
                .nullish(),
            badges: z
                .array(
                    z.object({
                        thumbnailBadgeViewModel: z
                            .object({
                                badgeStyle: z.string().nullish(),
                            })
                            .nullish(),
                    }),
                )
                .nullish(),
        })
        .nullish(),
});

const ytLockupViewModelSchema = z.object({
    contentId: z.string().nullish(),
    contentType: z.string().nullish(),
    contentImage: z
        .object({
            thumbnailViewModel: z
                .object({
                    overlays: z.array(ytLockupOverlaySchema).nullish(),
                })
                .nullish(),
        })
        .nullish(),
    rendererContext: z
        .object({
            commandContext: z
                .object({
                    onTap: z
                        .object({
                            innertubeCommand: z
                                .object({
                                    watchEndpoint: z
                                        .object({
                                            videoId: z.string().nullish(),
                                            playlistId: z.string().nullish(),
                                        })
                                        .nullish(),
                                })
                                .nullish(),
                        })
                        .nullish(),
                })
                .nullish(),
        })
        .nullish(),
});

const ytPlaylistEntrySchema = z.object({
    playlistVideoRenderer: ytPlaylistVideoRendererSchema.nullish(),
    playlistPanelVideoRenderer: ytPlaylistVideoRendererSchema.nullish(),
    lockupViewModel: ytLockupViewModelSchema.nullish(),
    continuationItemRenderer: ytContinuationItemRendererSchema.nullish(),
    continuationItemViewModel: ytContinuationItemViewModelSchema.nullish(),
});

const ytCfgSchema = z.object({
    INNERTUBE_API_KEY: z.string().nullish(),
    INNERTUBE_CLIENT_VERSION: z.string().nullish(),
    VISITOR_DATA: z.string().nullish(),
});

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function addSaturatingBytes(current: number, delta: number): number {
    const base =
        Number.isFinite(current) && current > 0 ? Math.min(current, Number.MAX_SAFE_INTEGER) : 0;
    if (!Number.isFinite(delta) || delta <= 0) return base;
    const remaining = Number.MAX_SAFE_INTEGER - base;
    return delta >= remaining ? Number.MAX_SAFE_INTEGER : base + delta;
}

function extractText(value: unknown): string | undefined {
    if (typeof value === "string") {
        const trimmed = value.trim();
        return trimmed || undefined;
    }
    const parsed = ytTextRunSchema.safeParse(value);
    if (!parsed.success) return undefined;
    if (parsed.data.simpleText?.trim()) return parsed.data.simpleText.trim();
    if (parsed.data.runs && parsed.data.runs.length > 0) {
        const joined = parsed.data.runs
            .map((part) => part.text ?? "")
            .join("")
            .trim();
        return joined || undefined;
    }
    return undefined;
}

function parsePositiveIntegerFromText(value: string | undefined): number | undefined {
    if (!value) return undefined;
    const match = /\d[\d,\s.]*/.exec(value);
    if (!match) return undefined;
    const digits = match[0].replaceAll(/[^\d]/g, "");
    if (!digits) return undefined;
    const parsed = Number(digits);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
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
        const entry = ytPlaylistEntrySchema.safeParse(rawEntry);
        if (!entry.success) continue;

        const renderer =
            entry.data.playlistVideoRenderer ?? entry.data.playlistPanelVideoRenderer ?? undefined;
        if (renderer?.videoId && YOUTUBE_VIDEO_ID_REGEX.test(renderer.videoId)) {
            let watchedOnYoutube = false;
            let isLive = false;

            for (const overlay of renderer.thumbnailOverlays ?? []) {
                const percent =
                    overlay.thumbnailOverlayResumePlaybackRenderer?.percentDurationWatched;
                if (typeof percent === "number" && percent >= WATCHED_PERCENT_THRESHOLD) {
                    watchedOnYoutube = true;
                }
                const style = overlay.thumbnailOverlayTimeStatusRenderer?.style;
                if (style === "LIVE" || style === "UPCOMING") {
                    isLive = true;
                }
            }

            items.push({
                videoId: renderer.videoId,
                ...(watchedOnYoutube && { watchedOnYoutube: true }),
                ...(renderer.isPlayable === false && { isPlayable: false }),
                ...(isLive && { isLive: true }),
            });
            continue;
        }

        const lockup = entry.data.lockupViewModel;
        if (lockup) {
            const watchEndpoint =
                lockup.rendererContext?.commandContext?.onTap?.innertubeCommand?.watchEndpoint;
            if (
                expectedPlaylistId &&
                watchEndpoint?.playlistId &&
                watchEndpoint.playlistId !== expectedPlaylistId
            ) {
                playlistIdMismatch = true;
                continue;
            }

            const videoId = lockup.contentId ?? watchEndpoint?.videoId ?? undefined;
            const isVideoLockup =
                lockup.contentType === undefined ||
                lockup.contentType === null ||
                lockup.contentType === "LOCKUP_CONTENT_TYPE_VIDEO";

            if (isVideoLockup && videoId && YOUTUBE_VIDEO_ID_REGEX.test(videoId)) {
                let watchedOnYoutube = false;
                let isLive = false;

                for (const overlay of lockup.contentImage?.thumbnailViewModel?.overlays ?? []) {
                    const bottom = overlay.thumbnailBottomOverlayViewModel;
                    const startPercent =
                        bottom?.progressBar?.thumbnailOverlayProgressBarViewModel?.startPercent;
                    if (
                        typeof startPercent === "number" &&
                        startPercent >= WATCHED_PERCENT_THRESHOLD
                    ) {
                        watchedOnYoutube = true;
                    }
                    for (const badge of bottom?.badges ?? []) {
                        const style = badge.thumbnailBadgeViewModel?.badgeStyle ?? "";
                        if (style.includes("LIVE") || style.includes("UPCOMING")) {
                            isLive = true;
                        }
                    }
                }

                items.push({
                    videoId,
                    ...(watchedOnYoutube && { watchedOnYoutube: true }),
                    ...(isLive && { isLive: true }),
                });
                continue;
            }
        }

        const token =
            entry.data.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token ??
            entry.data.continuationItemViewModel?.continuationCommand?.innertubeCommand
                ?.continuationCommand?.token;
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
    const contents = isRecord(root.contents) ? root.contents : undefined;
    const browse = isRecord(contents?.twoColumnBrowseResultsRenderer)
        ? contents.twoColumnBrowseResultsRenderer
        : undefined;
    const tabs = Array.isArray(browse?.tabs) ? browse.tabs : [];

    const candidates: unknown[] = [];
    for (const tab of tabs) {
        if (!isRecord(tab) || !isRecord(tab.tabRenderer)) continue;
        const tabContent = isRecord(tab.tabRenderer.content) ? tab.tabRenderer.content : undefined;
        const sectionList = isRecord(tabContent?.sectionListRenderer)
            ? tabContent.sectionListRenderer
            : undefined;
        const sectionContents = Array.isArray(sectionList?.contents) ? sectionList.contents : [];
        for (const section of sectionContents) {
            if (!isRecord(section) || !isRecord(section.itemSectionRenderer)) continue;
            if (Array.isArray(section.itemSectionRenderer.contents)) {
                candidates.push(section.itemSectionRenderer.contents);
            }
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

function extractThumbnailUrlFromRecord(root: Record<string, unknown>): string | undefined {
    const microformat = isRecord(root.microformat) ? root.microformat : undefined;
    const microformatData = isRecord(microformat?.microformatDataRenderer)
        ? microformat.microformatDataRenderer
        : undefined;
    const thumbnail = isRecord(microformatData?.thumbnail) ? microformatData.thumbnail : undefined;
    const thumbnails = Array.isArray(thumbnail?.thumbnails) ? thumbnail.thumbnails : [];

    let bestUrl: string | undefined;
    let bestWidth = -1;
    for (const candidate of thumbnails) {
        if (!isRecord(candidate) || typeof candidate.url !== "string") continue;
        const width = typeof candidate.width === "number" ? candidate.width : 0;
        if (width >= bestWidth) {
            bestWidth = width;
            bestUrl = candidate.url;
        }
    }
    return bestUrl;
}

function extractPlaylistMetadata(root: Record<string, unknown>): {
    title?: string;
    channelName?: string;
    thumbnailUrl?: string;
    declaredTotal?: number;
} {
    const metadata = isRecord(root.metadata) ? root.metadata : undefined;
    const playlistMetadata = isRecord(metadata?.playlistMetadataRenderer)
        ? metadata.playlistMetadataRenderer
        : undefined;

    const header = isRecord(root.header) ? root.header : undefined;
    const playlistHeader = isRecord(header?.playlistHeaderRenderer)
        ? header.playlistHeaderRenderer
        : undefined;
    const pageHeader = isRecord(header?.pageHeaderRenderer) ? header.pageHeaderRenderer : undefined;

    const microformat = isRecord(root.microformat) ? root.microformat : undefined;
    const microformatData = isRecord(microformat?.microformatDataRenderer)
        ? microformat.microformatDataRenderer
        : undefined;

    const title =
        extractText(playlistMetadata?.title) ??
        extractText(playlistHeader?.title) ??
        extractText(pageHeader?.pageTitle) ??
        extractText(microformatData?.title);

    let channelName = extractText(playlistHeader?.ownerText);
    if (!channelName) {
        const ownerRenderer = findNestedObjectByKey(root.sidebar, "videoOwnerRenderer", 8);
        channelName = extractText(ownerRenderer?.title);
    }
    if (!channelName && pageHeader) {
        const avatarStack = findNestedObjectByKey(pageHeader, "avatarStackViewModel", 12);
        const textObj = isRecord(avatarStack?.text) ? avatarStack.text : undefined;
        if (typeof textObj?.content === "string") {
            channelName = textObj.content.trim() || undefined;
        }
    }
    if (channelName) {
        channelName = channelName.replace(/^by\s+/i, "").trim() || undefined;
    }

    let declaredTotal = parsePositiveIntegerFromText(extractText(playlistHeader?.numVideosText));
    if (declaredTotal === undefined && Array.isArray(playlistHeader?.stats)) {
        for (const stat of playlistHeader.stats) {
            const candidate = parsePositiveIntegerFromText(extractText(stat));
            if (candidate !== undefined) {
                declaredTotal = candidate;
                break;
            }
        }
    }
    if (declaredTotal === undefined && pageHeader) {
        const contentMetadata = findNestedObjectByKey(pageHeader, "contentMetadataViewModel", 6);
        const rows = Array.isArray(contentMetadata?.metadataRows)
            ? contentMetadata.metadataRows
            : [];
        for (const row of rows) {
            if (!isRecord(row) || !Array.isArray(row.metadataParts)) continue;
            for (const part of row.metadataParts) {
                const text =
                    isRecord(part) && isRecord(part.text) && typeof part.text.content === "string"
                        ? part.text.content
                        : undefined;
                if (text && /\bvideo/i.test(text)) {
                    declaredTotal = parsePositiveIntegerFromText(text);
                    if (declaredTotal !== undefined) break;
                }
            }
            if (declaredTotal !== undefined) break;
        }
    }

    const thumbnailUrl = extractThumbnailUrlFromRecord(root);

    return {
        ...(title !== undefined && { title }),
        ...(channelName !== undefined && { channelName }),
        ...(thumbnailUrl !== undefined && { thumbnailUrl }),
        ...(declaredTotal !== undefined && { declaredTotal }),
    };
}

function classifyPlaylistAlerts(root: Record<string, unknown>): MediaEstimateError | undefined {
    const alerts = Array.isArray(root.alerts) ? root.alerts : [];
    const messages: string[] = [];

    for (const alert of alerts) {
        if (!isRecord(alert)) continue;
        const renderer = isRecord(alert.alertRenderer)
            ? alert.alertRenderer
            : isRecord(alert.alertWithButtonRenderer)
              ? alert.alertWithButtonRenderer
              : undefined;
        const text = extractText(renderer?.text);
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
    if (UNAVAILABLE_ALERT_REGEX.test(detail)) {
        return new MediaEstimateError("unavailable", detail);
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
        const openBraceIndex = match.index + match[0].length - 1;
        const jsonText = extractJsonObject(html, openBraceIndex);
        if (!jsonText) continue;

        try {
            const parsed = ytCfgSchema.safeParse(JSON.parse(jsonText) as unknown);
            if (!parsed.success) continue;
            innertubeKey ??= parsed.data.INNERTUBE_API_KEY ?? undefined;
            clientVersion ??= parsed.data.INNERTUBE_CLIENT_VERSION ?? undefined;
            visitorData ??= parsed.data.VISITOR_DATA ?? undefined;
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
        const openBraceIndex = match.index + match[0].length - 1;
        const jsonText = extractJsonObject(html, openBraceIndex);
        if (!jsonText) continue;

        try {
            const parsed = JSON.parse(jsonText) as unknown;
            if (!isRecord(parsed)) continue;

            const listRenderer = findNestedObjectByKey(parsed, "playlistVideoListRenderer");
            if (listRenderer) {
                const candidatePlaylistId =
                    typeof listRenderer.playlistId === "string"
                        ? listRenderer.playlistId
                        : undefined;
                if (candidatePlaylistId && candidatePlaylistId !== playlistId) {
                    lastError = new Error("Playlist ID mismatch in ytInitialData");
                    continue;
                }

                const { items, continuationToken } = parsePlaylistEntries(listRenderer.contents);
                const metadata = extractPlaylistMetadata(parsed);
                if (items.length === 0) {
                    const classifiedAlert = classifyPlaylistAlerts(parsed);
                    if (classifiedAlert) {
                        alertError = classifiedAlert;
                        continue;
                    }
                }

                return {
                    ...metadata,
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
                    const metadata = extractPlaylistMetadata(parsed);
                    return {
                        ...metadata,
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
            if (classifiedAlert) {
                alertError = classifiedAlert;
            }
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
    if (!isRecord(data)) {
        return { items: [] };
    }

    const actions = [
        ...(Array.isArray(data.onResponseReceivedActions) ? data.onResponseReceivedActions : []),
        ...(Array.isArray(data.onResponseReceivedEndpoints)
            ? data.onResponseReceivedEndpoints
            : []),
    ];

    const items: CachedPlaylistManifestItem[] = [];
    let continuationToken: string | undefined;

    for (const action of actions) {
        if (!isRecord(action)) continue;
        const append = isRecord(action.appendContinuationItemsAction)
            ? action.appendContinuationItemsAction
            : undefined;
        if (!append) continue;

        const parsed = parsePlaylistEntries(append.continuationItems);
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

export function partitionRemainingItems(
    items: readonly CachedPlaylistManifestItem[],
    watchedVideoKeys: ReadonlySet<VideoKey>,
    context: { currentVideoId?: string; currentIndex?: number } = {},
): { remainingItems: CachedPlaylistManifestItem[]; watchedCount: number } {
    const remainingItems: CachedPlaylistManifestItem[] = [];
    let watchedCount = 0;

    for (const [index, item] of items.entries()) {
        const position = index + 1;
        const isCurrent =
            (context.currentVideoId !== undefined && item.videoId === context.currentVideoId) ||
            (context.currentIndex !== undefined && position === context.currentIndex);

        const isWatched =
            item.watchedOnYoutube === true ||
            watchedVideoKeys.has(toVideoKey("youtube", item.videoId));

        if (isWatched) {
            watchedCount++;
        }

        const isBeforeCurrent =
            context.currentIndex !== undefined && position < context.currentIndex;

        if (isCurrent || (!isWatched && !isBeforeCurrent)) {
            remainingItems.push(item);
        }
    }

    return { remainingItems, watchedCount };
}

function pickCeilingFormat(
    formats: readonly VodMediaFormat[],
    targetResolution: number,
): VodMediaFormat | undefined {
    let bestBelowOrEqual: VodMediaFormat | undefined;
    let lowestAvailable: VodMediaFormat | undefined;

    for (const format of formats) {
        if (format.resolution <= targetResolution) {
            if (!bestBelowOrEqual || format.resolution > bestBelowOrEqual.resolution) {
                bestBelowOrEqual = format;
            }
        }
        if (!lowestAvailable || format.resolution < lowestAvailable.resolution) {
            lowestAvailable = format;
        }
    }

    return bestBelowOrEqual ?? lowestAvailable;
}

export function aggregatePlaylistBucket(
    items: readonly CachedPlaylistManifestItem[],
    estimatesByVideoId: ReadonlyMap<string, VodMediaEstimate>,
    header: { title?: string; channelName?: string; thumbnailUrl?: string },
): PlaylistBucket {
    const estimatedVods: VodMediaEstimate[] = [];
    const resolutionSet = new Set<number>();

    for (const item of items) {
        const estimate = estimatesByVideoId.get(item.videoId);
        if (!estimate || estimate.formats.length === 0) continue;
        estimatedVods.push(estimate);
        for (const format of estimate.formats) {
            if (format.resolution > 0) resolutionSet.add(format.resolution);
        }
    }

    if (estimatedVods.length === 0) {
        return {
            itemCount: items.length,
            estimatedCount: 0,
            fallbackCounts: {},
        };
    }

    let totalDurationSeconds = 0;
    let totalAudioBytes = 0;
    let audioCount = 0;
    let uniformAudioCodec: AudioCodec | undefined;
    let mixedAudioCodec = false;

    for (const vod of estimatedVods) {
        if (Number.isFinite(vod.durationSeconds) && vod.durationSeconds > 0) {
            totalDurationSeconds += vod.durationSeconds;
        }
        if (vod.audio && Number.isFinite(vod.audio.sizeBytes) && vod.audio.sizeBytes > 0) {
            totalAudioBytes = addSaturatingBytes(totalAudioBytes, vod.audio.sizeBytes);
            audioCount++;
            if (vod.audio.codec) {
                if (uniformAudioCodec === undefined) {
                    uniformAudioCodec = vod.audio.codec;
                } else if (uniformAudioCodec !== vod.audio.codec) {
                    mixedAudioCodec = true;
                }
            }
        }
    }

    const resolutions = [...resolutionSet].toSorted((a, b) => b - a);
    const fallbackCounts: Record<number, number> = {};
    const formats: VodMediaFormat[] = [];

    for (const resolution of resolutions) {
        let totalVideoBytes = 0;
        let fallbackCount = 0;

        for (const vod of estimatedVods) {
            const chosen = pickCeilingFormat(vod.formats, resolution);
            if (!chosen) continue;
            totalVideoBytes = addSaturatingBytes(totalVideoBytes, chosen.sizeBytes);
            if (chosen.resolution !== resolution) {
                fallbackCount++;
            }
        }

        if (totalVideoBytes <= 0) continue;

        if (fallbackCount > 0) {
            fallbackCounts[resolution] = fallbackCount;
        }

        formats.push({
            kind: "vod",
            resolution,
            sizeBytes: totalVideoBytes,
            sizePerSecondBytes:
                totalDurationSeconds > 0 ? totalVideoBytes / totalDurationSeconds : 0,
        });
    }

    if (formats.length === 0) {
        return {
            itemCount: items.length,
            estimatedCount: 0,
            fallbackCounts: {},
        };
    }

    const audio: AudioStreamInfo | undefined =
        audioCount > 0 && totalAudioBytes > 0
            ? {
                  formatId: 0,
                  ...(!mixedAudioCodec && uniformAudioCodec && { codec: uniformAudioCodec }),
                  sizeBytes: totalAudioBytes,
                  bytesPerSecond:
                      totalDurationSeconds > 0 ? totalAudioBytes / totalDurationSeconds : 0,
                  itags: [],
              }
            : undefined;

    const estimate: VodMediaEstimate = {
        platform: "youtube",
        contentType: "vod",
        ...(header.title !== undefined && { title: header.title }),
        ...(header.channelName !== undefined && { channelName: header.channelName }),
        ...(header.thumbnailUrl !== undefined && { thumbnailUrl: header.thumbnailUrl }),
        durationSeconds: totalDurationSeconds,
        formats,
        ...(audio !== undefined && { audio }),
    };

    return {
        itemCount: items.length,
        estimatedCount: estimatedVods.length,
        estimate,
        fallbackCounts,
    };
}

export function createLiveYoutubePlaylistSource(): YoutubePlaylistSourcePort {
    return {
        async fetchFirstPage(playlistId, { html, signal }) {
            if (html) {
                try {
                    const parsed = parseYoutubePlaylistHtml(html, playlistId);
                    if (parsed.items.length > 0) return parsed;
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

        async fetchContinuationPage(continuation, signal) {
            if (signal.aborted) {
                throw new MediaEstimateError("network_error", "Playlist continuation aborted");
            }

            const url = `https://www.youtube.com/youtubei/v1/browse?key=${encodeURIComponent(continuation.innertubeKey)}`;
            const headers: Record<string, string> = {
                "Content-Type": "application/json",
                "Accept-Language": "en-US,en;q=0.9",
            };
            if (continuation.visitorData) {
                headers["X-Goog-Visitor-Id"] = continuation.visitorData;
            }

            const res = await fetchAndRetry(url, {
                method: "POST",
                credentials: "include",
                headers,
                body: JSON.stringify({
                    context: {
                        client: {
                            clientName: "WEB",
                            clientVersion: continuation.clientVersion,
                        },
                    },
                    continuation: continuation.token,
                }),
            });

            if (!res.success) {
                throw classifyFetchFailure(
                    res,
                    `YouTube playlist continuation: ${res.error.message}`,
                    {
                        notFoundCode: "unavailable",
                        forbiddenCode: "restricted_content",
                    },
                );
            }

            try {
                const json = await readResponseJson(res.response, "YouTube playlist continuation");
                return parseYoutubePlaylistContinuation(json);
            } catch (err) {
                if (err instanceof MediaEstimateError) throw err;
                const detail = err instanceof Error ? err.message : String(err);
                throw new MediaEstimateError(
                    "network_error",
                    `YouTube playlist continuation: ${detail}`,
                    { cause: err },
                );
            }
        },

        estimateVideo(mediaId, { av1Supported }) {
            return estimateYoutube(
                { kind: "media", platform: "youtube", mediaId, isShorts: false },
                { av1Supported },
            );
        },
    };
}
