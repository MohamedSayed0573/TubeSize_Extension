import CONFIG from "@lib/constants";
import { getTrackingEnabled, watchTrackingEnabled } from "@lib/trackingPolicy";

import { refreshUsageBadge } from "@/badge";

export interface BackgroundTrackingPolicy {
    start(): () => void;
    ensureLoaded(): Promise<boolean>;
    isEnabled(): boolean;
}

export interface BackgroundTrackingPolicyDeps {
    loadEnabled?: () => Promise<boolean>;
    subscribeEnabled?: typeof watchTrackingEnabled;
    onPause?: () => Promise<void>;
    refreshBadge?: () => Promise<void>;
}

export function createBackgroundTrackingPolicy(
    deps: BackgroundTrackingPolicyDeps = {},
): BackgroundTrackingPolicy {
    const loadEnabled = deps.loadEnabled ?? getTrackingEnabled;
    const subscribeEnabled = deps.subscribeEnabled ?? watchTrackingEnabled;
    const refreshBadge = deps.refreshBadge ?? refreshUsageBadge;

    let enabled: boolean = CONFIG.DEFAULT_TRACKING_ENABLED;
    let hasLiveUpdate = false;
    let stopWatching: (() => void) | undefined;
    let hydrationPromise: Promise<boolean> | undefined;

    function ensureLoaded(): Promise<boolean> {
        hydrationPromise ??= loadEnabled()
            .then((loaded) => {
                if (!hasLiveUpdate) enabled = loaded;
                return enabled;
            })
            .catch((err) => {
                console.error("Failed to load tracking state:", err);
                return enabled;
            });
        return hydrationPromise.then(() => enabled);
    }

    function start(): () => void {
        if (stopWatching) return stopWatching;

        const unsubscribe = subscribeEnabled((next) => {
            hasLiveUpdate = true;
            const prev = enabled;
            enabled = next;
            if (prev !== next) {
                void (async () => {
                    if (!next && deps.onPause) {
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
        isEnabled: () => enabled,
    };
}
