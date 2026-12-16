import type { GenericVideoSource, PageVideo, PageVideoScan } from "@app-types/types";
import { resolveNominalResolution } from "@shared/domain/mediaEstimate";
import { parseEmbeddedPlatformUrl } from "@shared/domain/platformUrl";

import { classifyManifestUrl, type ObservedMedia } from "./mediaObserver";
import type { FrameScanResult, ScannedVideo } from "./scanTabFrames";

type GenericKind = GenericVideoSource["kind"];
type DirectVideoSource = Extract<GenericVideoSource, { kind: "direct" }>;

const MIN_VISIBLE_VIEWPORT_RATIO = 0.25;

function normalizeFrameUrl(rawUrl: string): string {
    try {
        const url = new URL(rawUrl);
        url.hash = "";
        return url.href;
    } catch {
        return rawUrl;
    }
}

// Each frame measures its own viewport, so a child frame video is only as visible
// as every ancestor iframe that contains it. Parent links are matched by frame URL.
function getFrameViewportRatios(frames: readonly FrameScanResult[]): Map<number, number> {
    const ratios = new Map<number, number>();
    const resolving = new Set<number>();

    const resolve = (frame: FrameScanResult): number => {
        if (frame.frameId === 0) return 1;
        const cached = ratios.get(frame.frameId);
        if (cached !== undefined) return cached;
        if (resolving.has(frame.frameId)) return 1;
        resolving.add(frame.frameId);

        const frameUrl = normalizeFrameUrl(frame.frameUrl);
        let bestRatio: number | undefined;
        for (const parent of frames) {
            if (parent.frameId === frame.frameId) continue;
            const matchingIframes = parent.iframes.filter(
                (iframe) => normalizeFrameUrl(iframe.url) === frameUrl,
            );
            if (matchingIframes.length === 0) continue;
            const parentRatio = resolve(parent);
            for (const iframe of matchingIframes) {
                const ratio = parentRatio * (iframe.viewportRatio ?? 1);
                bestRatio = bestRatio === undefined ? ratio : Math.max(bestRatio, ratio);
            }
        }

        resolving.delete(frame.frameId);
        const ratio = bestRatio ?? 1;
        ratios.set(frame.frameId, ratio);
        return ratio;
    };

    for (const frame of frames) resolve(frame);
    return ratios;
}

function effectiveViewportRatio(
    frameId: number,
    elementRatio: number | undefined,
    frameRatios: ReadonlyMap<number, number>,
): number {
    return (elementRatio ?? 1) * (frameRatios.get(frameId) ?? 1);
}

type ManifestGroup = {
    id: number;
    frameId: number;
    kind: "hls" | "dash";
    primary: ObservedMedia;
    urls: Set<string>;
    latestObservedAt: number;
};

type CandidateRank = {
    frameId: number;
    order: number;
};

type RankedCandidate = {
    video: PageVideo;
    rank: CandidateRank;
};

type Placement = {
    frameId: number;
    order?: number;
    isPlaying: boolean;
    viewportRatio?: number;
};

// A mounted element that can become a Page Video: either ready to emit, or an
// MSE player that still needs an observed manifest.
type MountedCandidate =
    | (Placement & { kind: "ready"; video: Omit<PageVideo, "id"> })
    | (Placement & { kind: "mse"; player: ScannedVideo });

function classifySourceUrl(url: string, mimeType?: string): GenericKind | undefined {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return undefined;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    return classifyManifestUrl(parsed, mimeType) ?? "direct";
}

function parseOriginAndDir(rawUrl: string): { origin: string; dir: string } | undefined {
    try {
        const parsed = new URL(rawUrl);
        const lastSlash = parsed.pathname.lastIndexOf("/");
        return {
            origin: parsed.origin.toLowerCase(),
            dir: parsed.pathname.slice(0, lastSlash + 1).toLowerCase(),
        };
    } catch {
        return undefined;
    }
}

function isRelatedHlsManifest(primaryUrl: string, candidateUrl: string): boolean {
    const primary = parseOriginAndDir(primaryUrl);
    const candidate = parseOriginAndDir(candidateUrl);
    if (!primary || !candidate || primary.origin !== candidate.origin) return false;
    return candidate.dir.startsWith(primary.dir);
}

function groupObservedManifests(manifests: readonly ObservedMedia[]): ManifestGroup[] {
    const ordered = manifests.toSorted((a, b) => a.observedAt - b.observedAt);
    const groups: ManifestGroup[] = [];
    let nextId = 0;

    for (const entry of ordered) {
        let matchedGroup: ManifestGroup | undefined;
        if (entry.kind === "hls") {
            for (let index = groups.length - 1; index >= 0; index--) {
                const candidate = groups[index]!;
                if (candidate.frameId !== entry.frameId || candidate.kind !== "hls") continue;
                if (
                    candidate.urls.has(entry.url) ||
                    isRelatedHlsManifest(candidate.primary.url, entry.url)
                ) {
                    matchedGroup = candidate;
                    break;
                }
            }
        } else {
            matchedGroup = groups.find(
                (candidate) =>
                    candidate.frameId === entry.frameId &&
                    candidate.kind === entry.kind &&
                    candidate.urls.has(entry.url),
            );
        }

        if (matchedGroup) {
            matchedGroup.urls.add(entry.url);
            matchedGroup.latestObservedAt = Math.max(
                matchedGroup.latestObservedAt,
                entry.observedAt,
            );
        } else {
            groups.push({
                id: nextId++,
                frameId: entry.frameId,
                kind: entry.kind,
                primary: entry,
                urls: new Set([entry.url]),
                latestObservedAt: entry.observedAt,
            });
        }
    }

    return groups;
}

function orderPlayersByPlayback(players: readonly ScannedVideo[]): ScannedVideo[] {
    return [
        ...players.filter((video) => video.isPlaying),
        ...players.filter((video) => !video.isPlaying),
    ];
}

function pairPlayers<T>(
    players: readonly ScannedVideo[],
    rankedMatches: readonly T[],
): Array<{ player: ScannedVideo; match: T }> {
    const orderedPlayers = orderPlayersByPlayback(players);
    const count = Math.min(orderedPlayers.length, rankedMatches.length);
    return Array.from({ length: count }, (_, index) => ({
        player: orderedPlayers[index]!,
        match: rankedMatches[index]!,
    }));
}

function toPlayerVideo(
    source: PageVideo["source"],
    player: ScannedVideo | undefined,
    title = player?.title,
): Omit<PageVideo, "id"> {
    return {
        source,
        title,
        isPlaying: player?.isPlaying ?? false,
        currentResolution: resolveNominalResolution(player?.videoWidth, player?.videoHeight),
    };
}

function toDirectSource(url: string, video: ScannedVideo | undefined): DirectVideoSource {
    const durationSeconds = video?.durationSeconds;
    const videoHeight = resolveNominalResolution(video?.videoWidth, video?.videoHeight);
    return {
        kind: "direct",
        url,
        ...(durationSeconds ? { durationSeconds } : undefined),
        ...(videoHeight ? { videoHeight } : undefined),
    };
}

function toGenericSource(
    kind: GenericKind,
    url: string,
    video: ScannedVideo | undefined,
): GenericVideoSource {
    if (kind === "direct") return toDirectSource(url, video);
    const durationSeconds = video?.durationSeconds;
    return { kind, url, ...(durationSeconds ? { durationSeconds } : undefined) };
}

function findPlayableSource(
    video: ScannedVideo,
    observedByUrl: ReadonlyMap<string, ObservedMedia>,
): { url: string; kind: GenericKind } | "mse" | undefined {
    if (video.currentSrc?.startsWith("blob:")) return "mse";
    const candidates = [
        ...(video.currentSrc
            ? [
                  {
                      url: video.currentSrc,
                      type: video.sources.find((source) => source.url === video.currentSrc)?.type,
                  },
              ]
            : []),
        ...video.sources,
    ];
    let hasBlob = false;
    for (const candidate of candidates) {
        if (candidate.url.startsWith("blob:")) {
            hasBlob = true;
            continue;
        }
        const kind =
            observedByUrl.get(candidate.url)?.kind ??
            classifySourceUrl(candidate.url, candidate.type);
        if (kind) return { url: candidate.url, kind };
    }
    return hasBlob ? "mse" : undefined;
}

function compareFrameOrder(a: CandidateRank, b: CandidateRank): number {
    const aIsSubframe = Number(a.frameId !== 0);
    const bIsSubframe = Number(b.frameId !== 0);
    if (aIsSubframe !== bIsSubframe) return aIsSubframe - bIsSubframe;
    if (a.frameId !== b.frameId) return a.frameId - b.frameId;
    return a.order - b.order;
}

// A candidate keeps the earliest page position across every frame it appears in.
function earlierRank(a: CandidateRank, b: CandidateRank): CandidateRank {
    return compareFrameOrder(a, b) < 0 ? a : b;
}

type EmbedFrameState = {
    frameId: number;
    video?: ScannedVideo;
    pageTitle?: string;
};

type CandidateCollector = {
    add: (video: Omit<PageVideo, "id">, rank?: Partial<CandidateRank>) => void;
    toSortedVideos: () => PageVideo[];
};

function createCandidateCollector(): CandidateCollector {
    const detected = new Map<string, RankedCandidate>();
    let fallbackOrder = 0;

    return {
        add(video, rank = {}) {
            const id =
                video.source.kind === "platform-embed"
                    ? `embed:${video.source.url}`
                    : `${video.source.kind}:${video.source.url}`;
            const incomingRank: CandidateRank = {
                frameId: rank.frameId ?? 0,
                order: rank.order ?? fallbackOrder++,
            };
            const existing = detected.get(id);
            if (!existing) {
                detected.set(id, { video: { id, ...video }, rank: incomingRank });
                return;
            }

            const preferIncoming = video.isPlaying && !existing.video.isPlaying;
            const primary = preferIncoming ? video : existing.video;
            const secondary = preferIncoming ? existing.video : video;
            detected.set(id, {
                video: {
                    id,
                    source: primary.source,
                    title: primary.title ?? secondary.title,
                    isPlaying: existing.video.isPlaying || video.isPlaying,
                    currentResolution: primary.currentResolution ?? secondary.currentResolution,
                },
                rank: earlierRank(existing.rank, incomingRank),
            });
        },
        toSortedVideos() {
            return [...detected.values()]
                .toSorted(
                    (a, b) =>
                        Number(b.video.isPlaying) - Number(a.video.isPlaying) ||
                        compareFrameOrder(a.rank, b.rank),
                )
                .map((entry) => entry.video);
        },
    };
}

// Frames hosting a platform player (e.g. a YouTube embed's own document)
// report playback state for that embed instead of standalone videos.
function indexEmbedFrames(frames: readonly FrameScanResult[]) {
    const embedFrameStates = new Map<string, EmbedFrameState>();
    const embedFrameIds = new Set<number>();

    for (const frame of frames) {
        const embedded = parseEmbeddedPlatformUrl(frame.frameUrl);
        if (!embedded) continue;
        embedFrameIds.add(frame.frameId);
        const best = frame.videos.find((video) => video.isPlaying) ?? frame.videos[0];
        const existing = embedFrameStates.get(embedded.canonicalUrl);
        if (!existing || (best?.isPlaying && !existing.video?.isPlaying)) {
            embedFrameStates.set(embedded.canonicalUrl, {
                frameId: frame.frameId,
                video: best ?? existing?.video,
                pageTitle: frame.pageTitle ?? existing?.pageTitle,
            });
        }
    }

    return { embedFrameStates, embedFrameIds };
}

function toEmbedCandidate(
    canonicalUrl: string,
    placement: Omit<Placement, "isPlaying">,
    title: string | undefined,
    playerState: ScannedVideo | undefined,
): MountedCandidate {
    const video = toPlayerVideo({ kind: "platform-embed", url: canonicalUrl }, playerState, title);
    return { kind: "ready", ...placement, isPlaying: video.isPlaying, video };
}

function collectMountedCandidates(
    frames: readonly FrameScanResult[],
    embedFrameStates: ReadonlyMap<string, EmbedFrameState>,
    embedFrameIds: ReadonlySet<number>,
    observedByUrl: ReadonlyMap<string, ObservedMedia>,
    frameRatios: ReadonlyMap<number, number>,
): MountedCandidate[] {
    const mounted: MountedCandidate[] = [];
    const mountedEmbedUrls = new Set<string>();

    for (const frame of frames) {
        for (const iframe of frame.iframes) {
            const embedded = parseEmbeddedPlatformUrl(iframe.url);
            if (!embedded) continue;
            mountedEmbedUrls.add(embedded.canonicalUrl);
            const state = embedFrameStates.get(embedded.canonicalUrl);
            mounted.push(
                toEmbedCandidate(
                    embedded.canonicalUrl,
                    {
                        frameId: frame.frameId,
                        order: iframe.order,
                        viewportRatio: effectiveViewportRatio(
                            frame.frameId,
                            iframe.viewportRatio,
                            frameRatios,
                        ),
                    },
                    iframe.title ?? state?.video?.title ?? state?.pageTitle,
                    state?.video,
                ),
            );
        }

        if (embedFrameIds.has(frame.frameId)) continue;

        for (const video of frame.videos) {
            const title = video.title ?? (frame.videos.length === 1 ? frame.pageTitle : undefined);
            const placement: Placement = {
                frameId: frame.frameId,
                order: video.order,
                isPlaying: video.isPlaying,
                viewportRatio: effectiveViewportRatio(
                    frame.frameId,
                    video.viewportRatio,
                    frameRatios,
                ),
            };
            const playable = findPlayableSource(video, observedByUrl);
            if (playable === "mse") {
                mounted.push({ kind: "mse", ...placement, player: { ...video, title } });
            } else if (playable) {
                mounted.push({
                    kind: "ready",
                    ...placement,
                    video: toPlayerVideo(
                        toGenericSource(playable.kind, playable.url, video),
                        video,
                        title,
                    ),
                });
            }
        }
    }

    // Embed frames whose parent <iframe> URL did not parse (e.g. it redirected).
    // Their position in the parent page is unknown, so they count as visible.
    for (const [canonicalUrl, state] of embedFrameStates) {
        if (mountedEmbedUrls.has(canonicalUrl)) continue;
        mounted.push(
            toEmbedCandidate(
                canonicalUrl,
                { frameId: state.frameId, order: state.video?.order },
                state.video?.title ?? state.pageTitle,
                state.video,
            ),
        );
    }

    return mounted;
}

function createViewportFilter(candidates: readonly Placement[]): (candidate: Placement) => boolean {
    const ratio = (candidate: Placement) => candidate.viewportRatio ?? 1;
    const isPrimary = (candidate: Placement) =>
        candidate.isPlaying || ratio(candidate) >= MIN_VISIBLE_VIEWPORT_RATIO;
    return candidates.some(isPrimary) ? isPrimary : (candidate) => ratio(candidate) > 0;
}

function groupPlayersByFrame(candidates: readonly MountedCandidate[]): Map<number, ScannedVideo[]> {
    const byFrame = new Map<number, ScannedVideo[]>();
    for (const candidate of candidates) {
        if (candidate.kind !== "mse") continue;
        const players = byFrame.get(candidate.frameId) ?? [];
        players.push(candidate.player);
        byFrame.set(candidate.frameId, players);
    }
    return byFrame;
}

export function selectPageVideos(
    frames: readonly FrameScanResult[],
    observedMedia: readonly ObservedMedia[],
): PageVideoScan {
    const { embedFrameStates, embedFrameIds } = indexEmbedFrames(frames);
    const frameRatios = getFrameViewportRatios(frames);

    const observedByUrl = new Map<string, ObservedMedia>();
    for (const entry of observedMedia) {
        const existing = observedByUrl.get(entry.url);
        if (!existing || entry.observedAt >= existing.observedAt) {
            observedByUrl.set(entry.url, entry);
        }
    }

    const pageMedia = observedMedia.filter((entry) => !embedFrameIds.has(entry.frameId));
    const manifestGroups = groupObservedManifests(pageMedia);
    const manifestFrameIds = new Set(manifestGroups.map((group) => group.frameId));

    const mounted = collectMountedCandidates(
        frames,
        embedFrameStates,
        embedFrameIds,
        observedByUrl,
        frameRatios,
    );
    const playedManifestUrls = new Set<string>();
    for (const candidate of mounted) {
        if (candidate.kind !== "ready") continue;
        const { source } = candidate.video;
        if (source.kind === "hls" || source.kind === "dash") playedManifestUrls.add(source.url);
    }

    // MSE players only become Page Videos when their frame has a manifest to pair with.
    const eligible = mounted.filter(
        (candidate) => candidate.kind === "ready" || manifestFrameIds.has(candidate.frameId),
    );
    const isShown = createViewportFilter(eligible);
    const shown = eligible.filter(isShown);

    const collector = createCandidateCollector();
    for (const candidate of shown) {
        if (candidate.kind === "ready") collector.add(candidate.video, candidate);
    }

    const mseFrameIds = new Set(groupPlayersByFrame(mounted).keys());
    const openGroups = manifestGroups.filter(
        (group) => ![...group.urls].some((url) => playedManifestUrls.has(url)),
    );

    for (const [frameId, players] of groupPlayersByFrame(shown)) {
        if (!manifestFrameIds.has(frameId)) continue;
        // Older manifest groups beyond the active player count are typically
        // stale streams from in-page video switches.
        const frameGroups = openGroups
            .filter((group) => group.frameId === frameId)
            .toSorted((a, b) => b.latestObservedAt - a.latestObservedAt);
        for (const { player, match: group } of pairPlayers(players, frameGroups)) {
            collector.add(
                toPlayerVideo(toGenericSource(group.kind, group.primary.url, player), player),
                { frameId, order: player.order },
            );
        }
    }

    // Remaining distinct stream groups from frames without scanned MSE videos.
    for (const group of openGroups) {
        if (mseFrameIds.has(group.frameId)) continue;
        collector.add(
            {
                source: toGenericSource(group.kind, group.primary.url, undefined),
                isPlaying: false,
            },
            { frameId: group.frameId },
        );
    }

    const videos = collector.toSortedVideos();
    return {
        videos,
        hasOffscreenVideo: videos.length === 0 && shown.length < eligible.length,
    };
}
