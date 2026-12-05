import {
    DEFAULT_TRACKING_POLICY,
    evaluateTrackingPolicy,
    getTrackingPolicy,
    type TrackingDecision,
    type TrackingPolicy,
    watchTrackingPolicy,
} from "@lib/trackingPolicy";

export interface BackgroundTrackingPolicy {
    readonly current: TrackingPolicy;
    ensureLoaded(): Promise<TrackingPolicy>;
    evaluate(urlOrOrigin: string): TrackingDecision;
    dispose(): void;
}

export interface BackgroundTrackingPolicyDeps {
    loadPolicy?: () => Promise<TrackingPolicy>;
    subscribePolicy?: typeof watchTrackingPolicy;
    onTrackingEnabledChange?: (enabled: boolean) => void | Promise<void>;
}

export function createBackgroundTrackingPolicy(
    deps: BackgroundTrackingPolicyDeps = {},
): BackgroundTrackingPolicy {
    const loadPolicy = deps.loadPolicy ?? getTrackingPolicy;
    const subscribePolicy = deps.subscribePolicy ?? watchTrackingPolicy;
    const onTrackingEnabledChange = deps.onTrackingEnabledChange;

    let current: TrackingPolicy = DEFAULT_TRACKING_POLICY;
    let hasLiveUpdate = false;
    let disposed = false;

    const unsubscribe = subscribePolicy((next) => {
        if (disposed) return;
        hasLiveUpdate = true;
        const prevEnabled = current.trackingEnabled;
        current = next;
        if (prevEnabled !== next.trackingEnabled && onTrackingEnabledChange) {
            void Promise.resolve(onTrackingEnabledChange(next.trackingEnabled)).catch((err) => {
                console.error("Failed to handle trackingEnabled change:", err);
            });
        }
    });

    const hydrationPromise: Promise<TrackingPolicy> = (async () => {
        try {
            const loaded = await loadPolicy();
            if (!disposed && !hasLiveUpdate) {
                current = loaded;
            }
        } catch (err) {
            console.error("Failed to load tracking policy:", err);
        }
        return current;
    })();

    return {
        get current() {
            return current;
        },
        ensureLoaded() {
            return hydrationPromise.then(() => current);
        },
        evaluate(urlOrOrigin: string) {
            return evaluateTrackingPolicy(current, urlOrOrigin);
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            unsubscribe();
        },
    };
}
