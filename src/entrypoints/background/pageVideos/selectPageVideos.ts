import type {
    GenericVideoSource,
    PageVideo,
    PageVideoScan,
    ProgressiveAudioTrack,
} from "@app-types/types";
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

type FrameTracks = {
    videoTracks: ObservedProgressiveTrack[];
    audio?: ObservedProgressiveTrack;
};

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

function pairPlayers<T>(
    players: readonly ScannedVideo[],
    rankedMatches: readonly T[],
): Array<{ player: ScannedVideo; match: T }> {
    const orderedPlayers = [
        ...players.filter((video) => video.isPlaying),
        ...players.filter((video) => !video.isPlaying),
    ];
    const count = Math.min(orderedPlayers.length, rankedMatches.length);
    return Array.from({ length: count }, (_, index) => ({
        player: orderedPlayers[index]!,
        match: rankedMatches[index]!,
    }));
}

function toDirectSource(url: string, video: ScannedVideo | undefined): DirectVideoSource {
    const durationSeconds = video?.durationSeconds;
    return {
        kind: "direct",
        url,
        ...(durationSeconds ? { durationSeconds } : undefined),
        ...(video?.videoHeight ? { videoHeight: video.videoHeight } : undefined),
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
    const pairedAudio: ProgressiveAudioTrack | undefined = audio
        ? {
              url: audio.url,
              ...(audio.totalBytes ? { sizeBytes: audio.totalBytes } : undefined),
          }
        : undefined;
    return {
        ...toDirectSource(track.url, player),
        ...(track.totalBytes ? { sizeBytes: track.totalBytes } : undefined),
        ...(pairedAudio ? { audio: pairedAudio } : undefined),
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
    const isPlaying = playerState?.isPlaying ?? false;
    return {
        kind: "ready",
        ...placement,
        isPlaying,
        video: {
            source: { kind: "platform-embed", url: canonicalUrl },
            title,
            isPlaying,
            currentResolution: resolveNominalResolution(
                playerState?.videoWidth,
                playerState?.videoHeight,
            ),
        },
    };
}

function collectMountedCandidates(
    frames: readonly FrameScanResult[],
    embedFrameStates: ReadonlyMap<string, EmbedFrameState>,
    embedFrameIds: ReadonlySet<number>,
    observedManifestByUrl: ReadonlyMap<string, ObservedManifest>,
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
                        viewportRatio: iframe.viewportRatio,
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
                viewportRatio: video.viewportRatio,
            };
            const playable = findPlayableSource(video, observedManifestByUrl);
            if (playable === "mse") {
                mounted.push({ kind: "mse", ...placement, player: { ...video, title } });
            } else if (playable) {
                mounted.push({
                    kind: "ready",
                    ...placement,
                    video: {
                        source: toGenericSource(playable.kind, playable.url, video),
                        title,
                        isPlaying: video.isPlaying,
                        currentResolution: video.videoHeight,
                    },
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

function compareTrackRank(a: ObservedProgressiveTrack, b: ObservedProgressiveTrack): number {
    return b.observedAt - a.observedAt || b.observedBytes - a.observedBytes;
}

// Progressive tracks per manifest-less frame, most recent first. Tracks a plain
// <video src> already plays are not MSE tracks.
function indexProgressiveTracks(
    media: readonly ObservedMedia[],
    manifestFrameIds: ReadonlySet<number>,
    directUrls: ReadonlySet<string>,
): Map<number, FrameTracks> {
    const tracks = media
        .filter(
            (entry): entry is ObservedProgressiveTrack =>
                !isManifest(entry) &&
                !manifestFrameIds.has(entry.frameId) &&
                !directUrls.has(entry.url),
        )
        .toSorted(compareTrackRank);

    const byFrame = new Map<number, FrameTracks>();
    for (const track of tracks) {
        const frameTracks = byFrame.get(track.frameId) ?? { videoTracks: [] };
        if (track.kind === "progressive-video") {
            frameTracks.videoTracks.push(track);
        } else {
            frameTracks.audio ??= track;
        }
        byFrame.set(track.frameId, frameTracks);
    }
    return byFrame;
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
    );
    const readySources = mounted.flatMap((candidate) =>
        candidate.kind === "ready" ? [candidate.video.source] : [],
    );
    const directUrls = new Set(
        readySources.flatMap((source) => (source.kind === "direct" ? [source.url] : [])),
    );
    const playedManifestUrls = new Set(
        readySources.flatMap((source) =>
            source.kind === "hls" || source.kind === "dash" ? [source.url] : [],
        ),
    );
    const tracksByFrame = indexProgressiveTracks(pageMedia, manifestFrameIds, directUrls);

    // MSE players only become Page Videos when their frame has media to pair with.
    const eligible = mounted.filter(
        (candidate) =>
            candidate.kind === "ready" ||
            manifestFrameIds.has(candidate.frameId) ||
            (tracksByFrame.get(candidate.frameId)?.videoTracks.length ?? 0) > 0,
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
                    {
                        source: toGenericSource(group.kind, group.primary.url, player),
                        title: player.title,
                        isPlaying: player.isPlaying,
                        currentResolution: player.videoHeight,
                    },
                    { frameId, order: player.order },
                );
            }
            continue;
        }

        const frameTracks = tracksByFrame.get(frameId);
        if (!frameTracks) continue;
        for (const { player, match: track } of pairPlayers(players, frameTracks.videoTracks)) {
            collector.add(
                {
                    source: toProgressiveSource(track, frameTracks.audio, player),
                    title: player.title,
                    isPlaying: player.isPlaying,
                    currentResolution: player.videoHeight,
                },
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
                        video.hasMediaKeys && (video.isPlaying || (video.viewportRatio ?? 1) > 0),
                ),
        );
    return {
        videos,
        hasOffscreenVideo:
            videos.length === 0 && !hasProtectedVideo && shown.length < eligible.length,
        ...(hasProtectedVideo ? { hasProtectedVideo: true } : undefined),
    };
}
