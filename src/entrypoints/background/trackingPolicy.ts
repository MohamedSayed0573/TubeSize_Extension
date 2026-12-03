import type { SettingsMap } from "@app-types/types";
import { getSettings, watchSettings } from "@lib/settings";
import {
    DEFAULT_TRACKING_POLICY,
    evaluateTrackingPolicy,
    type TrackingDecision,
    type TrackingPolicy,
} from "@lib/trackingPolicy";

export interface BackgroundTrackingPolicy {
    readonly current: TrackingPolicy;
    ensureLoaded(): Promise<TrackingPolicy>;
    evaluate(urlOrOrigin: string): TrackingDecision;
    dispose(): void;
}

export interface BackgroundTrackingPolicyDeps {
    loadSettings?: () => Promise<SettingsMap>;
    subscribeSettings?: typeof watchSettings;
    onTrackingEnabledChange?: (enabled: boolean) => void | Promise<void>;
}

function toTrackingPolicy(settings: SettingsMap): TrackingPolicy {
    return {
        trackingEnabled: settings.trackingEnabled,
        excludeLocalAddresses: settings.excludeLocalAddresses,
        excludedSites: settings.excludedSites,
    };
}

export function createBackgroundTrackingPolicy(
    deps: BackgroundTrackingPolicyDeps = {},
): BackgroundTrackingPolicy {
    const loadSettings = deps.loadSettings ?? getSettings;
    const subscribeSettings = deps.subscribeSettings ?? watchSettings;
    const onTrackingEnabledChange = deps.onTrackingEnabledChange;

    let current: TrackingPolicy = DEFAULT_TRACKING_POLICY;
    let hasLiveUpdate = false;
    let disposed = false;

    const unsubscribe = subscribeSettings((settings) => {
        if (disposed) return;
        hasLiveUpdate = true;
        const prevEnabled = current.trackingEnabled;
        const next = toTrackingPolicy(settings);
        current = next;
        if (prevEnabled !== next.trackingEnabled && onTrackingEnabledChange) {
            void Promise.resolve(onTrackingEnabledChange(next.trackingEnabled)).catch((err) => {
                console.error("Failed to handle trackingEnabled change:", err);
            });
        }
    });

    const hydrationPromise: Promise<TrackingPolicy> = (async () => {
        try {
            const settings = await loadSettings();
            if (!disposed && !hasLiveUpdate) {
                current = toTrackingPolicy(settings);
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
