import type { PageVideoScan } from "@app-types/types";
import pLimit from "p-limit";

import { type MediaHeaderProbe, probeMediaHeader } from "@/entrypoints/background/media";

import {
    createMediaObserver,
    isManifest,
    type ObservedMedia,
    type ObservedProgressiveTrack,
} from "./mediaObserver";
import { type FrameScanResult, scanTabFrames } from "./scanTabFrames";
import {
    effectiveViewportRatio,
    getFrameViewportRatios,
    isMseVideo,
    selectPageVideos,
} from "./selectPageVideos";

const MAX_HEADER_PROBES_PER_SCAN = 20;
const HEADER_PROBE_CONCURRENCY = 6;
const HEADER_PROBE_BUDGET_MS = 2_000;

export type PageVideoDiscovery = {
    start(): () => void;
    scanTab(tabId: number): Promise<PageVideoScan>;
};

function collectTracksToProbe(
    frames: readonly FrameScanResult[],
    observedMedia: readonly ObservedMedia[],
    lastProbeAt: ReadonlyMap<string, number>,
): ObservedProgressiveTrack[] {
    const manifestFrameIds = new Set(
        observedMedia.filter(isManifest).map((entry) => entry.frameId),
    );
    const frameViewportRatios = getFrameViewportRatios(frames);
    const mseFrameIds = new Set(
        frames
            .filter(
                (frame) =>
                    !manifestFrameIds.has(frame.frameId) &&
                    frame.videos.some(
                        (video) =>
                            isMseVideo(video) &&
                            (video.isPlaying ||
                                effectiveViewportRatio(
                                    frame.frameId,
                                    video.viewportRatio,
                                    frameViewportRatios,
                                ) > 0),
                    ),
            )
            .map((frame) => frame.frameId),
    );
    if (mseFrameIds.size === 0) return [];

    const unprobed = observedMedia
        .filter(
            (entry): entry is ObservedProgressiveTrack =>
                !isManifest(entry) && mseFrameIds.has(entry.frameId) && !entry.probe,
        )
        .toSorted(
            (a, b) =>
                // Sort by last probe time (0 for never-probed tracks) so failed
                // probes rotate behind untried tracks and stalled requests cannot
                // keep starving later candidates on every scan.
                (lastProbeAt.get(a.url) ?? 0) - (lastProbeAt.get(b.url) ?? 0) ||
                b.observedBytes - a.observedBytes ||
                b.observedAt - a.observedAt,
        );

    const uniqueByUrl = new Map<string, ObservedProgressiveTrack>();
    for (const track of unprobed) {
        if (!uniqueByUrl.has(track.url)) {
            uniqueByUrl.set(track.url, track);
            if (uniqueByUrl.size >= MAX_HEADER_PROBES_PER_SCAN) break;
        }
    }
    return [...uniqueByUrl.values()];
}

export function createPageVideoDiscovery(): PageVideoDiscovery {
    const observer = createMediaObserver();
    const lastProbeAtByTab = new Map<number, Map<string, number>>();

    function getLastProbeAt(tabId: number): Map<string, number> {
        let lastProbeAt = lastProbeAtByTab.get(tabId);
        if (!lastProbeAt) {
            lastProbeAt = new Map();
            lastProbeAtByTab.set(tabId, lastProbeAt);
        }
        return lastProbeAt;
    }

    return {
        start: () => observer.start(),
        async scanTab(tabId) {
            const frames = await scanTabFrames(tabId);
            let observedMedia = await observer.getObservedMedia(tabId);

            const lastProbeAt = getLastProbeAt(tabId);
            const observedUrls = new Set(
                observedMedia.filter((entry) => !isManifest(entry)).map((entry) => entry.url),
            );
            for (const url of lastProbeAt.keys()) {
                if (!observedUrls.has(url)) lastProbeAt.delete(url);
            }

            const toProbe = collectTracksToProbe(frames, observedMedia, lastProbeAt);
            if (toProbe.length > 0) {
                const limit = pLimit(HEADER_PROBE_CONCURRENCY);
                const deadline = Date.now() + HEADER_PROBE_BUDGET_MS;
                const probes = new Map<string, MediaHeaderProbe>();
                await Promise.all(
                    toProbe.map((track) =>
                        limit(async () => {
                            const remainingMs = deadline - Date.now();
                            if (remainingMs <= 0) return;
                            lastProbeAt.set(track.url, Date.now());
                            // Header probes are best-effort: never send cross-origin
                            // cookies to URLs that a page merely requested.
                            const result = await probeMediaHeader(track.url, {
                                timeoutMs: remainingMs,
                            });
                            if (result) {
                                probes.set(track.url, result);
                                lastProbeAt.delete(track.url);
                            }
                        }),
                    ),
                );
                if (probes.size > 0) {
                    await observer.saveTrackProbes(tabId, probes);
                    observedMedia = await observer.getObservedMedia(tabId);
                }
            }

            return selectPageVideos(frames, observedMedia);
        },
    };
}
