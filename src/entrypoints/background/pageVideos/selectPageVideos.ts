import type { GenericVideoSource, PageVideo, PageVideoScan } from "@app-types/types";
import { getSiteKey, getSiteLabel } from "@shared/domain/domain";
import { resolveNominalResolution } from "@shared/domain/mediaEstimate";
import { parseEmbeddedPlatformUrl } from "@shared/domain/platformUrl";

import {
    classifyManifestUrl,
    isManifest,
    type ObservedManifest,
    type ObservedMedia,
    type ObservedProgressiveTrack,
} from "./mediaObserver";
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
export function getFrameViewportRatios(frames: readonly FrameScanResult[]): Map<number, number> {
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

export function effectiveViewportRatio(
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
    primary: ObservedManifest;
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
// MSE player that still needs an observed manifest or progressive track.
type MountedCandidate =
    | (Placement & { kind: "ready"; video: Omit<PageVideo, "id"> })
    | (Placement & { kind: "mse"; player: ScannedVideo });

type TrackRole = "video" | "audio" | "muxed";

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

function groupObservedManifests(manifests: readonly ObservedManifest[]): ManifestGroup[] {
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

export function isMseVideo(video: ScannedVideo): boolean {
    return (
        Boolean(video.currentSrc?.startsWith("blob:")) ||
        (!video.currentSrc && video.sources.length === 0 && Boolean(video.hasLoadedMedia))
    );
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

function toProgressiveSource(
    track: ObservedProgressiveTrack,
    audio: ObservedProgressiveTrack | undefined,
    player: ScannedVideo,
): DirectVideoSource {
    const combinedSizeBytes =
        track.totalBytes !== undefined ? track.totalBytes + (audio?.totalBytes ?? 0) : undefined;
    return {
        ...toDirectSource(track.url, player),
        ...(combinedSizeBytes ? { sizeBytes: combinedSizeBytes } : undefined),
    };
}

function findPlayableSource(
    video: ScannedVideo,
    observedManifestByUrl: ReadonlyMap<string, ObservedManifest>,
): { url: string; kind: GenericKind } | "mse" | undefined {
    if (video.currentSrc?.startsWith("blob:")) return "mse";
    // Media attached via srcObject reports no source URL at all.
    if (!video.currentSrc && video.sources.length === 0) {
        return video.hasLoadedMedia ? "mse" : undefined;
    }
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
            observedManifestByUrl.get(candidate.url)?.kind ??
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

// A lone video borrows its frame's page title, unless that title is only the bare site name.
function soleVideoPageTitle(frame: FrameScanResult): string | undefined {
    if (frame.videos.length !== 1 || !frame.pageTitle) return undefined;
    const siteLabel = getSiteLabel(getSiteKey(frame.frameUrl));
    return frame.pageTitle.toLowerCase() === siteLabel.toLowerCase() ? undefined : frame.pageTitle;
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
    observedManifestByUrl: ReadonlyMap<string, ObservedManifest>,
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

        const pageTitle = soleVideoPageTitle(frame);
        for (const video of frame.videos) {
            const title = video.title ?? pageTitle;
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
            const playable = findPlayableSource(video, observedManifestByUrl);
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

function getTrackRole(track: ObservedProgressiveTrack): TrackRole {
    if (track.probe?.role) return track.probe.role;
    return track.mimeHint === "audio" ? "audio" : "video";
}

function durationsMatch(
    trackDuration: number | undefined,
    targetDuration: number | undefined,
): boolean {
    if (!trackDuration || !targetDuration) return false;
    return Math.abs(trackDuration - targetDuration) <= Math.max(2, targetDuration * 0.03);
}

function hasDurationConflict(
    trackDuration: number | undefined,
    targetDuration: number | undefined,
): boolean {
    return (
        Boolean(trackDuration && targetDuration) && !durationsMatch(trackDuration, targetDuration)
    );
}

function resolutionMatchScore(track: ObservedProgressiveTrack, player: ScannedVideo): number {
    const probeW = track.probe?.width;
    const probeH = track.probe?.height;
    if (!probeW || !probeH || !player.videoHeight) return 0;
    if (player.videoWidth && probeW === player.videoWidth && probeH === player.videoHeight) {
        return 2;
    }
    return probeH === player.videoHeight || probeW === player.videoHeight ? 1 : 0;
}

function compareTrackActivity(a: ObservedProgressiveTrack, b: ObservedProgressiveTrack): number {
    return b.observedBytes - a.observedBytes || b.observedAt - a.observedAt;
}

// Progressive tracks per manifest-less frame. Tracks a plain <video src> already plays
// are not MSE tracks.
function indexProgressiveTracks(
    media: readonly ObservedMedia[],
    manifestFrameIds: ReadonlySet<number>,
    directUrls: ReadonlySet<string>,
): Map<number, ObservedProgressiveTrack[]> {
    const byFrame = new Map<number, ObservedProgressiveTrack[]>();
    for (const entry of media) {
        if (isManifest(entry) || manifestFrameIds.has(entry.frameId) || directUrls.has(entry.url)) {
            continue;
        }
        const list = byFrame.get(entry.frameId) ?? [];
        list.push(entry);
        byFrame.set(entry.frameId, list);
    }
    return byFrame;
}

function pickBestTrack(
    tracks: readonly ObservedProgressiveTrack[],
    usedUrls: ReadonlySet<string>,
    matchesRole: (role: TrackRole) => boolean,
    targetDuration: number | undefined,
    compare: (a: ObservedProgressiveTrack, b: ObservedProgressiveTrack) => number,
): ObservedProgressiveTrack | undefined {
    const pool = tracks.filter(
        (track) =>
            !usedUrls.has(track.url) &&
            matchesRole(getTrackRole(track)) &&
            !hasDurationConflict(track.probe?.durationSeconds, targetDuration),
    );
    if (pool.length === 0) return undefined;
    const durationMatched = pool.filter((track) =>
        durationsMatch(track.probe?.durationSeconds, targetDuration),
    );
    return (durationMatched.length > 0 ? durationMatched : pool).toSorted(compare)[0];
}

function selectProgressiveTrackForPlayer(
    player: ScannedVideo,
    tracks: readonly ObservedProgressiveTrack[],
    usedUrls: ReadonlySet<string>,
): { video: ObservedProgressiveTrack; audio?: ObservedProgressiveTrack } | undefined {
    const video = pickBestTrack(
        tracks,
        usedUrls,
        (role) => role !== "audio",
        player.durationSeconds,
        (a, b) =>
            resolutionMatchScore(b, player) - resolutionMatchScore(a, player) ||
            compareTrackActivity(a, b),
    );
    if (!video) return undefined;
    if (getTrackRole(video) === "muxed") return { video };

    const audio = pickBestTrack(
        tracks,
        usedUrls,
        (role) => role === "audio",
        player.durationSeconds ?? video.probe?.durationSeconds,
        compareTrackActivity,
    );
    return { video, audio };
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

    const observedManifestByUrl = new Map<string, ObservedManifest>();
    for (const entry of observedMedia.filter(isManifest)) {
        const existing = observedManifestByUrl.get(entry.url);
        if (!existing || entry.observedAt >= existing.observedAt) {
            observedManifestByUrl.set(entry.url, entry);
        }
    }

    const pageMedia = observedMedia.filter((entry) => !embedFrameIds.has(entry.frameId));
    const manifestGroups = groupObservedManifests(pageMedia.filter(isManifest));
    const manifestFrameIds = new Set(manifestGroups.map((group) => group.frameId));

    const mounted = collectMountedCandidates(
        frames,
        embedFrameStates,
        embedFrameIds,
        observedManifestByUrl,
        frameRatios,
    );
    const directUrls = new Set<string>();
    const playedManifestUrls = new Set<string>();
    for (const candidate of mounted) {
        if (candidate.kind !== "ready") continue;
        const { source } = candidate.video;
        if (source.kind === "direct") directUrls.add(source.url);
        else if (source.kind === "hls" || source.kind === "dash")
            playedManifestUrls.add(source.url);
    }
    const tracksByFrame = indexProgressiveTracks(pageMedia, manifestFrameIds, directUrls);

    // MSE players only become Page Videos when their frame has media to pair with.
    const eligible = mounted.filter(
        (candidate) =>
            candidate.kind === "ready" ||
            manifestFrameIds.has(candidate.frameId) ||
            (tracksByFrame
                .get(candidate.frameId)
                ?.some((track) => getTrackRole(track) !== "audio") ??
                false),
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
        if (manifestFrameIds.has(frameId)) {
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
            continue;
        }

        const frameTracks = tracksByFrame.get(frameId);
        if (!frameTracks) continue;
        const usedTrackUrls = new Set<string>();
        for (const player of orderPlayersByPlayback(players)) {
            const matched = selectProgressiveTrackForPlayer(player, frameTracks, usedTrackUrls);
            if (!matched) continue;
            usedTrackUrls.add(matched.video.url);
            if (matched.audio) usedTrackUrls.add(matched.audio.url);
            collector.add(
                toPlayerVideo(toProgressiveSource(matched.video, matched.audio, player), player),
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
    const hasProtectedVideo =
        videos.length === 0 &&
        frames.some(
            (frame) =>
                !embedFrameIds.has(frame.frameId) &&
                frame.videos.some(
                    (video) =>
                        video.hasMediaKeys &&
                        (video.isPlaying ||
                            effectiveViewportRatio(
                                frame.frameId,
                                video.viewportRatio,
                                frameRatios,
                            ) > 0),
                ),
        );
    return {
        videos,
        hasOffscreenVideo:
            videos.length === 0 && !hasProtectedVideo && shown.length < eligible.length,
        ...(hasProtectedVideo ? { hasProtectedVideo: true } : undefined),
    };
}
