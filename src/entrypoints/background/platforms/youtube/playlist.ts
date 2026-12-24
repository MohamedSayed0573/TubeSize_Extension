import type { PlaylistFormatTier, VodMediaEstimate } from "@app-types/platforms.types";
import { MediaEstimateError } from "@shared/domain/mediaEstimateError";
import type { CachedPlaylistManifestItem } from "@shared/extension/mediaCache";
import { Effect } from "effect";

import { attempt, fetchBoundedText } from "@/entrypoints/background/media";

import { extractJsonObject } from "./innertube";

export const DEFAULT_MAX_PLAYLIST_ITEMS = 100;
const MAX_PLAYLIST_HTML_BYTES = 8 * 1024 * 1024;
const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const INITIAL_DATA_RE =
    /(?:var\s+ytInitialData|window\[(?:'|")ytInitialData(?:'|")\]|\bytInitialData)\s*=\s*\{/g;
const SIGN_IN_RE = /\b(?:sign in|log in|login)\b|تسجيل الدخول/i;
const PRIVATE_RE = /\b(?:private playlist|playlist is private|restricted)\b|قائمة خاصة/i;

export type PlaylistPage = {
    title?: string;
    items: CachedPlaylistManifestItem[];
    hasMore?: boolean;
};

const isRec = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
const asStr = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const at = (root: unknown, path: string): unknown =>
    path.split(".").reduce<unknown>((cur, k) => (isRec(cur) ? cur[k] : undefined), root);
const isLive = (v: unknown) => /LIVE|UPCOMING/.test(asStr(v) ?? "");
const extractText = (v: unknown): string | undefined =>
    isRec(v)
        ? (asStr(v.simpleText) ??
          asStr(
              asArr(v.runs)
                  .map((p) => (isRec(p) && typeof p.text === "string" ? p.text : ""))
                  .join(""),
          ))
        : asStr(v);

function parseEntries(rawContents: unknown, expectedListId?: string) {
    const items: CachedPlaylistManifestItem[] = [];
    let hasMore = false;
    let mismatch = false;

    for (const entry of asArr(rawContents)) {
        if (!isRec(entry)) continue;
        const r = isRec(entry.playlistVideoRenderer) ? entry.playlistVideoRenderer : undefined;
        const rId = asStr(r?.videoId);
        if (r && rId && VIDEO_ID_RE.test(rId)) {
            const live = asArr(r.thumbnailOverlays).some((o) =>
                isLive(at(o, "thumbnailOverlayTimeStatusRenderer.style")),
            );
            items.push({
                videoId: rId,
                ...(r.isPlayable === false && { isPlayable: false }),
                ...(live && { isLive: true }),
            });
            continue;
        }
        const l = isRec(entry.lockupViewModel) ? entry.lockupViewModel : undefined;
        if (l) {
            const ep = at(l, "rendererContext.commandContext.onTap.innertubeCommand.watchEndpoint");
            const epListId = asStr(at(ep, "playlistId"));
            if (expectedListId && epListId && epListId !== expectedListId) {
                mismatch = true;
                continue;
            }
            const id = asStr(l.contentId) ?? asStr(at(ep, "videoId"));
            const isVid = l.contentType == null || l.contentType === "LOCKUP_CONTENT_TYPE_VIDEO";
            if (isVid && id && VIDEO_ID_RE.test(id)) {
                const live = asArr(at(l, "contentImage.thumbnailViewModel.overlays")).some((o) =>
                    asArr(at(o, "thumbnailBottomOverlayViewModel.badges")).some((b) =>
                        isLive(at(b, "thumbnailBadgeViewModel.badgeStyle")),
                    ),
                );
                items.push({ videoId: id, ...(live && { isLive: true }) });
                continue;
            }
        }
        if (entry.continuationItemRenderer || entry.continuationItemViewModel) hasMore = true;
    }
    return { items, ...(hasMore && { hasMore }), ...(mismatch && { mismatch }) };
}

function findNested(root: unknown, key: string, depth = 12): Record<string, unknown> | undefined {
    if (depth < 0 || !root || typeof root !== "object") return undefined;
    if (isRec(root) && isRec(root[key])) return root[key];
    for (const child of Array.isArray(root) ? root : Object.values(root)) {
        const found = findNested(child, key, depth - 1);
        if (found) return found;
    }
    return undefined;
}

function classifyAlerts(root: Record<string, unknown>): MediaEstimateError | undefined {
    const detail = asArr(root.alerts)
        .map(
            (a) =>
                extractText(at(a, "alertRenderer.text")) ??
                extractText(at(a, "alertWithButtonRenderer.text")),
        )
        .filter(Boolean)
        .join(" — ");
    if (!detail) return undefined;
    const code = SIGN_IN_RE.test(detail)
        ? "sign_in_required"
        : PRIVATE_RE.test(detail)
          ? "restricted_content"
          : "unavailable";
    return new MediaEstimateError(code, detail);
}

function makePage(
    title: string | undefined,
    items: CachedPlaylistManifestItem[],
    hasMore?: boolean,
): PlaylistPage {
    return { ...(title && { title }), items, ...(hasMore && { hasMore }) };
}

export function parseYoutubePlaylistHtml(html: string, playlistId: string): PlaylistPage {
    let alertError: MediaEstimateError | undefined;
    let lastError: Error | undefined;

    for (const match of html.matchAll(INITIAL_DATA_RE)) {
        const json = extractJsonObject(html, match.index + match[0].length - 1);
        if (!json) continue;
        try {
            const parsed: unknown = JSON.parse(json);
            if (!isRec(parsed)) continue;
            const title =
                extractText(at(parsed, "metadata.playlistMetadataRenderer.title")) ??
                extractText(at(parsed, "header.playlistHeaderRenderer.title")) ??
                extractText(at(parsed, "header.pageHeaderRenderer.pageTitle")) ??
                extractText(at(parsed, "microformat.microformatDataRenderer.title"));

            const list = findNested(parsed, "playlistVideoListRenderer");
            if (list) {
                if (asStr(list.playlistId) && asStr(list.playlistId) !== playlistId) {
                    lastError = new Error("Playlist ID mismatch");
                    continue;
                }
                const { items, hasMore } = parseEntries(list.contents);
                if (items.length === 0 && (alertError = classifyAlerts(parsed))) continue;
                return makePage(title, items, hasMore);
            }

            for (const tab of asArr(at(parsed, "contents.twoColumnBrowseResultsRenderer.tabs"))) {
                for (const section of asArr(
                    at(tab, "tabRenderer.content.sectionListRenderer.contents"),
                )) {
                    const { items, hasMore, mismatch } = parseEntries(
                        at(section, "itemSectionRenderer.contents"),
                        playlistId,
                    );
                    if (items.length > 0) return makePage(title, items, hasMore);
                    if (mismatch) lastError = new Error("Playlist ID mismatch");
                }
            }
            alertError ??= classifyAlerts(parsed);
        } catch (err) {
            lastError = err instanceof Error ? err : new Error(String(err));
        }
    }

    if (alertError) throw alertError;
    throw new MediaEstimateError(
        "unavailable",
        lastError?.message ?? "Could not extract playlist data",
    );
}

export function fetchYoutubePlaylistPage(
    playlistId: string,
): Effect.Effect<PlaylistPage, MediaEstimateError> {
    const url = `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`;
    return fetchBoundedText(url, {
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
    }).pipe(
        Effect.flatMap(({ text }) => attempt(() => parseYoutubePlaylistHtml(text, playlistId))),
    );
}

export function aggregatePlaylistFormats(
    items: readonly CachedPlaylistManifestItem[],
    estimatesByVideoId: ReadonlyMap<string, VodMediaEstimate>,
) {
    let estimatedCount = 0;
    let durationSeconds = 0;
    let hasAudio = false;
    const tiers = new Map<number, PlaylistFormatTier>();

    for (const item of items) {
        const est = estimatesByVideoId.get(item.videoId);
        if (!est || est.formats.length === 0) continue;
        const dur =
            Number.isFinite(est.durationSeconds) && est.durationSeconds > 0
                ? est.durationSeconds
                : 0;
        const audio =
            est.audio && Number.isFinite(est.audio.sizeBytes) && est.audio.sizeBytes > 0
                ? est.audio.sizeBytes
                : 0;
        const seen = new Set<number>();
        for (const f of est.formats) {
            if (
                f.resolution <= 0 ||
                !Number.isFinite(f.sizeBytes) ||
                f.sizeBytes <= 0 ||
                seen.has(f.resolution)
            ) {
                continue;
            }
            seen.add(f.resolution);
            const t = tiers.get(f.resolution) ?? {
                resolution: f.resolution,
                videoCount: 0,
                videoSizeBytes: 0,
                audioSizeBytes: 0,
                durationSeconds: 0,
            };
            t.videoCount += 1;
            t.videoSizeBytes += f.sizeBytes;
            t.audioSizeBytes += audio;
            t.durationSeconds += dur;
            tiers.set(f.resolution, t);
        }
        if (seen.size > 0) {
            estimatedCount += 1;
            durationSeconds += dur;
            if (audio > 0) hasAudio = true;
        }
    }

    return {
        estimatedCount,
        durationSeconds,
        hasAudio,
        formats: [...tiers.values()].toSorted((a, b) => b.resolution - a.resolution),
    };
}
