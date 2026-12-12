import type { GenericVideoSource, PageVideo, PageVideoScan } from "@app-types/types";
import { getSiteLabel } from "@shared/domain/domain";
import { resolveNominalResolution } from "@shared/domain/mediaEstimate";
import { parseEmbeddedPlatformUrl } from "@shared/domain/platformUrl";

import { classifyManifestUrl, type ObservedMedia } from "./manifestObserver";
import type { FrameScanResult, ScannedVideo } from "./scanTabFrames";

type GenericKind = GenericVideoSource["kind"];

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

function groupObservedManifests(
    manifests: readonly (ObservedMedia & { kind: "hls" | "dash" })[],
): ManifestGroup[] {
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

function pairPlayersWithGroups(
    players: readonly ScannedVideo[],
    groups: readonly ManifestGroup[],
): Array<{ player: ScannedVideo; group: ManifestGroup }> {
    const orderedPlayers = [
        ...players.filter((video) => video.isPlaying),
        ...players.filter((video) => !video.isPlaying),
    ];
    const orderedGroups = groups.toSorted((a, b) => b.latestObservedAt - a.latestObservedAt);
    const count = Math.min(orderedPlayers.length, orderedGroups.length);
    return Array.from({ length: count }, (_, index) => ({
        player: orderedPlayers[index]!,
        group: orderedGroups[index]!,
    }));
}

function toGenericSource(
    kind: GenericKind,
    url: string,
    video: ScannedVideo | undefined,
): GenericVideoSource {
    const durationSeconds = video?.durationSeconds;
    if (kind === "direct") {
        return {
            kind,
            url,
            ...(durationSeconds ? { durationSeconds } : undefined),
            ...(video?.videoHeight ? { videoHeight: video.videoHeight } : undefined),
        };
    }
    return { kind, url, ...(durationSeconds ? { durationSeconds } : undefined) };
}

// Progressive MSE players split video and audio into separate files with no
// manifest. The estimator probes both candidates and sums their sizes.
function toProgressiveSource(
    trackUrls: readonly string[],
    video: ScannedVideo | undefined,
): GenericVideoSource {
    const [url, ...additionalUrls] = trackUrls;
    const durationSeconds = video?.durationSeconds;
    return {
        kind: "direct",
        url: url!,
        ...(additionalUrls.length > 0 ? { additionalUrls } : undefined),
        ...(durationSeconds ? { durationSeconds } : undefined),
        ...(video?.videoHeight ? { videoHeight: video.videoHeight } : undefined),
    };
}

function rankProgressiveTracks(tracks: readonly ObservedMedia[]): ObservedMedia[] {
    return [...tracks].toSorted((a, b) => {
        const streamed = (b.streamedBytes ?? 0) - (a.streamedBytes ?? 0);
        if (streamed !== 0) return streamed;
        const hits = (b.hits ?? 1) - (a.hits ?? 1);
        if (hits !== 0) return hits;
        return b.observedAt - a.observedAt;
    });
}

const DURATION_MATCH_TOLERANCE_SECONDS = 1;

// Pick the dominant video track plus its separate audio track. Preloads of
// neighbouring videos are ignored when the provider exposes a media identity.
// The most-streamed group can belong to a reel the user already scrolled past,
// so a provider duration matching the active player wins over raw byte totals.
function selectProgressiveCandidates(
    tracks: readonly ObservedMedia[],
    player: ScannedVideo | undefined,
): ObservedMedia[] {
    const ranked = rankProgressiveTracks(tracks);
    const playerDuration = player?.durationSeconds;
    const durationMatched =
        playerDuration === undefined
            ? []
            : ranked.filter(
                  (track) =>
                      track.durationSeconds !== undefined &&
                      Math.abs(track.durationSeconds - playerDuration) <=
                          DURATION_MATCH_TOLERANCE_SECONDS,
              );
    const candidates = durationMatched.length > 0 ? durationMatched : ranked;
    const largest = candidates[0];
    if (!largest) return [];

    const grouped = largest.mediaGroup
        ? candidates.filter((track) => track.mediaGroup === largest.mediaGroup)
        : candidates;
    const video = grouped.find((track) => track.track !== "audio") ?? grouped[0]!;
    const audio = grouped.find((track) => track.track === "audio" && track.url !== video.url);
    return audio ? [video, audio] : [video];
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
        const observed = observedByUrl.get(candidate.url);
        const kind = observed
            ? observed.kind === "progressive"
                ? "direct"
                : observed.kind
            : classifySourceUrl(candidate.url, candidate.type);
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
                .toSorted((a, b) => compareFrameOrder(a.rank, b.rank))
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

const MIN_VIEWPORT_RATIO = 0.25;

function viewportRatioOf(video: ScannedVideo): number {
    return video.viewportRatio ?? 0;
}

// Feeds preload off-screen players. Keep only videos that are playing or
// meaningfully in the viewport. When nothing qualifies, keep paused players
// that still touch the viewport so a paused page video resolves, but drop the
// fully off-screen preloads a feed or photo post leaves mounted: otherwise a
// post with no video on screen reports one of its neighbours.
function selectInViewport(
    videos: readonly ScannedVideo[],
    includeOffscreen: boolean,
): ScannedVideo[] {
    if (includeOffscreen) return [...videos];
    const relevant = videos.filter(
        (video) => video.isPlaying || viewportRatioOf(video) >= MIN_VIEWPORT_RATIO,
    );
    if (relevant.length > 0) return relevant;
    return videos.filter((video) => video.viewportRatio === undefined || video.viewportRatio > 0);
}

// A page title that only repeats the site name ("Facebook", "Instagram") is
// not a usable video title; the popup shows "<Site> Video" instead.
function isSiteNameTitle(title: string, frameUrl: string): boolean {
    return title.trim().toLowerCase() === getSiteLabel(frameUrl).trim().toLowerCase();
}

// In a feed a single page title cannot describe every player, so the page title
// is only used when the frame holds one video. Off-screen preloads still count:
// dropping them from the list must not promote a feed's page title.
function resolveVideoTitle(frame: FrameScanResult, video: ScannedVideo): string | undefined {
    if (video.title) return video.title;
    if (frame.videos.length !== 1) return undefined;
    return frame.pageTitle && !isSiteNameTitle(frame.pageTitle, frame.frameUrl)
        ? frame.pageTitle
        : undefined;
}

function pickActivePlayer(players: readonly ScannedVideo[]): ScannedVideo {
    return (
        players.find((video) => video.isPlaying) ??
        players.reduce((best, video) =>
            viewportRatioOf(video) > viewportRatioOf(best) ? video : best,
        )
    );
}

function collectFrameCandidates(
    frames: readonly FrameScanResult[],
    embedFrameStates: ReadonlyMap<string, EmbedFrameState>,
    embedFrameIds: ReadonlySet<number>,
    observedByUrl: ReadonlyMap<string, ObservedMedia>,
    manifestGroups: readonly ManifestGroup[],
    progressiveByFrame: ReadonlyMap<number, ObservedMedia[]>,
    collector: CandidateCollector,
    includeOffscreen: boolean,
) {
    const claimedGroupIds = new Set<number>();
    const pendingMseByFrame = new Map<number, ScannedVideo[]>();

    for (const frame of frames) {
        for (const iframe of frame.iframes) {
            const embedded = parseEmbeddedPlatformUrl(iframe.url);
            if (!embedded) continue;
            const playerState = embedFrameStates.get(embedded.canonicalUrl)?.video;
            collector.add(
                {
                    source: { kind: "platform-embed", url: embedded.canonicalUrl },
                    title: iframe.title,
                    isPlaying: playerState?.isPlaying ?? false,
                    currentResolution: resolveNominalResolution(
                        playerState?.videoWidth,
                        playerState?.videoHeight,
                    ),
                },
                {
                    frameId: frame.frameId,
                    order: iframe.order,
                },
            );
        }

        if (embedFrameIds.has(frame.frameId)) continue;

        const videosInViewport = selectInViewport(frame.videos, includeOffscreen);
        for (const video of videosInViewport) {
            const title = resolveVideoTitle(frame, video);
            const playable = findPlayableSource(video, observedByUrl);

            if (playable === "mse") {
                const list = pendingMseByFrame.get(frame.frameId) ?? [];
                list.push({ ...video, title });
                pendingMseByFrame.set(frame.frameId, list);
                continue;
            }
            if (!playable) {
                // Meta-style players leave `src`/`currentSrc` empty and feed the
                // element through Media Source Extensions. Only claim such a
                // player when progressive tracks were actually observed.
                if (
                    progressiveByFrame.has(frame.frameId) &&
                    (video.isPlaying || video.durationSeconds !== undefined)
                ) {
                    const list = pendingMseByFrame.get(frame.frameId) ?? [];
                    list.push({ ...video, title });
                    pendingMseByFrame.set(frame.frameId, list);
                }
                continue;
            }

            if (playable.kind === "hls" || playable.kind === "dash") {
                for (const group of manifestGroups) {
                    if (group.urls.has(playable.url)) claimedGroupIds.add(group.id);
                }
            }

            collector.add(
                {
                    source: toGenericSource(playable.kind, playable.url, video),
                    title,
                    isPlaying: video.isPlaying,
                    currentResolution: video.videoHeight,
                },
                {
                    frameId: frame.frameId,
                    order: video.order,
                },
            );
        }
    }

    for (const [canonicalUrl, state] of embedFrameStates) {
        collector.add(
            {
                source: { kind: "platform-embed", url: canonicalUrl },
                title: state.video?.title ?? state.pageTitle,
                isPlaying: state.video?.isPlaying ?? false,
                currentResolution: state.video?.videoHeight,
            },
            {
                frameId: state.frameId,
                order: state.video?.order,
            },
        );
    }

    return { claimedGroupIds, pendingMseByFrame };
}

function pairMseAndOrphanManifests(
    pendingMseByFrame: ReadonlyMap<number, ScannedVideo[]>,
    manifestGroups: readonly ManifestGroup[],
    progressiveByFrame: ReadonlyMap<number, ObservedMedia[]>,
    claimedGroupIds: Set<number>,
    collector: CandidateCollector,
) {
    for (const [frameId, framePlayers] of pendingMseByFrame) {
        const frameGroups = manifestGroups.filter(
            (group) => group.frameId === frameId && !claimedGroupIds.has(group.id),
        );

        if (frameGroups.length === 0) {
            const player = pickActivePlayer(framePlayers);
            const tracks = selectProgressiveCandidates(
                progressiveByFrame.get(frameId) ?? [],
                player,
            );
            if (tracks.length > 0) {
                collector.add(
                    {
                        source: toProgressiveSource(
                            tracks.map((track) => track.url),
                            player,
                        ),
                        title: player.title,
                        isPlaying: player.isPlaying,
                        currentResolution: player.videoHeight,
                    },
                    {
                        frameId,
                        order: player.order,
                    },
                );
            }
            continue;
        }

        for (const { player, group } of pairPlayersWithGroups(framePlayers, frameGroups)) {
            claimedGroupIds.add(group.id);
            collector.add(
                {
                    source: toGenericSource(group.kind, group.primary.url, player),
                    title: player.title,
                    isPlaying: player.isPlaying,
                    currentResolution: player.videoHeight,
                },
                {
                    frameId,
                    order: player.order,
                },
            );
        }

        // Older manifest groups in the same frame beyond the active player count
        // are typically stale streams from in-page video switches.
        for (const group of frameGroups) {
            claimedGroupIds.add(group.id);
        }
    }

    // Remaining distinct stream groups from frames without scanned MSE videos.
    for (const group of manifestGroups) {
        if (claimedGroupIds.has(group.id)) continue;
        collector.add(
            {
                source: toGenericSource(group.kind, group.primary.url, undefined),
                isPlaying: false,
            },
            { frameId: group.frameId },
        );
    }
}

function collectPageVideos(
    frames: readonly FrameScanResult[],
    observedMedia: readonly ObservedMedia[],
    includeOffscreen: boolean,
): PageVideo[] {
    const collector = createCandidateCollector();
    const { embedFrameStates, embedFrameIds } = indexEmbedFrames(frames);

    const manifests = observedMedia.filter(
        (entry): entry is ObservedMedia & { kind: "hls" | "dash" } =>
            entry.kind !== "progressive" && !embedFrameIds.has(entry.frameId),
    );
    const manifestGroups = groupObservedManifests(manifests);

    const progressiveByFrame = new Map<number, ObservedMedia[]>();
    for (const entry of observedMedia) {
        if (entry.kind !== "progressive" || embedFrameIds.has(entry.frameId)) continue;
        const tracks = progressiveByFrame.get(entry.frameId) ?? [];
        tracks.push(entry);
        progressiveByFrame.set(entry.frameId, tracks);
    }

    const observedByUrl = new Map<string, ObservedMedia>();
    for (const entry of observedMedia) {
        const existing = observedByUrl.get(entry.url);
        if (!existing || entry.observedAt >= existing.observedAt) {
            observedByUrl.set(entry.url, entry);
        }
    }

    const { claimedGroupIds, pendingMseByFrame } = collectFrameCandidates(
        frames,
        embedFrameStates,
        embedFrameIds,
        observedByUrl,
        manifestGroups,
        progressiveByFrame,
        collector,
        includeOffscreen,
    );

    pairMseAndOrphanManifests(
        pendingMseByFrame,
        manifestGroups,
        progressiveByFrame,
        claimedGroupIds,
        collector,
    );

    return collector.toSortedVideos();
}

export function selectPageVideos(
    frames: readonly FrameScanResult[],
    observedMedia: readonly ObservedMedia[],
): PageVideo[] {
    return collectPageVideos(frames, observedMedia, false);
}

export function scanPageVideos(
    frames: readonly FrameScanResult[],
    observedMedia: readonly ObservedMedia[],
): PageVideoScan {
    const videos = selectPageVideos(frames, observedMedia);
    if (videos.length > 0) return { videos, hasOffscreenVideo: false };
    return {
        videos: [],
        hasOffscreenVideo: collectPageVideos(frames, observedMedia, true).length > 0,
    };
}
