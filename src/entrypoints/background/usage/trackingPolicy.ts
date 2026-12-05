import {
    DEFAULT_TRACKING_POLICY,
    getTrackingPolicy,
    isUrlTracked,
    type TrackingPolicy,
    watchTrackingPolicy,
} from "@lib/trackingPolicy";

import { refreshUsageBadge } from "@/badge";

export interface BackgroundTrackingPolicy {
    start(): () => void;
    ensureLoaded(): Promise<TrackingPolicy>;
    isTracked(urlOrOrigin: string): boolean;
}

export interface BackgroundTrackingPolicyDeps {
    loadPolicy?: () => Promise<TrackingPolicy>;
    subscribePolicy?: typeof watchTrackingPolicy;
    onPause?: () => Promise<void>;
    refreshBadge?: () => Promise<void>;
}

export function createBackgroundTrackingPolicy(
    deps: BackgroundTrackingPolicyDeps = {},
): BackgroundTrackingPolicy {
    const loadPolicy = deps.loadPolicy ?? getTrackingPolicy;
    const subscribePolicy = deps.subscribePolicy ?? watchTrackingPolicy;
    const refreshBadge = deps.refreshBadge ?? refreshUsageBadge;

    let current: TrackingPolicy = DEFAULT_TRACKING_POLICY;
    let hasLiveUpdate = false;
    let stopWatching: (() => void) | undefined;
    let hydrationPromise: Promise<TrackingPolicy> | undefined;

    function ensureLoaded(): Promise<TrackingPolicy> {
        hydrationPromise ??= loadPolicy()
            .then((loaded) => {
                if (!hasLiveUpdate) current = loaded;
                return current;
            })
            .catch((err) => {
                console.error("Failed to load tracking policy:", err);
                return current;
            });
        return hydrationPromise.then(() => current);
    }

    function start(): () => void {
        if (stopWatching) return stopWatching;

        const unsubscribe = subscribePolicy((next) => {
            hasLiveUpdate = true;
            const prevEnabled = current.trackingEnabled;
            current = next;
            if (prevEnabled !== next.trackingEnabled) {
                void (async () => {
                    if (!next.trackingEnabled && deps.onPause) {
                        await deps.onPause().catch((err) => {
                            console.error("Failed to flush usage before pause:", err);
                        });
                    }
                    await refreshBadge().catch((err) => {
                        console.error("Failed to refresh usage badge:", err);
                    });
                })();
            }
        });
        void ensureLoaded();

        stopWatching = () => {
            stopWatching = undefined;
            unsubscribe();
        };
        return stopWatching;
    }

    return {
        start,
        ensureLoaded,
        isTracked: (urlOrOrigin) => isUrlTracked(current, urlOrOrigin),
    };
}
