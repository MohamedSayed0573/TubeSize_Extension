import CONFIG from "@shared/utils/constants";
import { storage } from "@wxt-dev/storage";

const trackingEnabledItem = storage.defineItem<boolean>("sync:trackingEnabled", {
    fallback: CONFIG.DEFAULT_TRACKING_ENABLED,
});

export function getTrackingEnabled(): Promise<boolean> {
    return trackingEnabledItem.getValue();
}

export function setTrackingEnabled(enabled: boolean): Promise<void> {
    return trackingEnabledItem.setValue(enabled);
}

export function watchTrackingEnabled(onChange: (enabled: boolean) => void): () => void {
    return trackingEnabledItem.watch((next) => {
        onChange(next);
    });
}
