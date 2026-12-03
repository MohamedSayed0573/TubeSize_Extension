import type { ExcludedSite, SettingsMap } from "@app-types/types";
import CONFIG from "@lib/constants";
import { sanitizeExcludedSites } from "@lib/trackingPolicy";
import { storage } from "@wxt-dev/storage";

const toasterEnabledItem = storage.defineItem<boolean>("sync:toasterEnabled", {
    fallback: CONFIG.DEFAULT_TOASTER_ENABLED,
});

const toasterThresholdItem = storage.defineItem<number>("sync:toasterThreshold", {
    fallback: CONFIG.DEFAULT_TOASTER_THRESHOLD,
});

const cacheTTLItem = storage.defineItem<number>("sync:cacheTTL", {
    fallback: CONFIG.DEFAULT_CACHE_TTL,
});

const advancedViewItem = storage.defineItem<boolean>("sync:advancedView", {
    fallback: CONFIG.DEFAULT_ADVANCED_VIEW,
});

const popupIncludeAudioItem = storage.defineItem<boolean>("sync:includeAudio", {
    fallback: CONFIG.DEFAULT_INCLUDE_AUDIO,
});

const hoverPreviewEnabledItem = storage.defineItem<boolean>("sync:hoverPreviewEnabled", {
    fallback: CONFIG.DEFAULT_HOVER_PREVIEW_ENABLED,
});

const trackingEnabledItem = storage.defineItem<boolean>("sync:trackingEnabled", {
    fallback: CONFIG.DEFAULT_TRACKING_ENABLED,
});

const excludeLocalAddressesItem = storage.defineItem<boolean>("sync:excludeLocalAddresses", {
    fallback: CONFIG.DEFAULT_EXCLUDE_LOCAL_ADDRESSES,
});

const excludedSitesItem = storage.defineItem<ExcludedSite[]>("sync:excludedSites", {
    fallback: [],
});

const SETTINGS_ITEMS = [
    toasterEnabledItem,
    toasterThresholdItem,
    cacheTTLItem,
    advancedViewItem,
    hoverPreviewEnabledItem,
    trackingEnabledItem,
    excludeLocalAddressesItem,
    excludedSitesItem,
] as const;

export async function getSettings(): Promise<SettingsMap> {
    const [
        toasterEnabled,
        toasterThreshold,
        cacheTTL,
        advancedView,
        hoverPreviewEnabled,
        trackingEnabled,
        excludeLocalAddresses,
        rawExcludedSites,
    ] = await Promise.all([
        toasterEnabledItem.getValue(),
        toasterThresholdItem.getValue(),
        cacheTTLItem.getValue(),
        advancedViewItem.getValue(),
        hoverPreviewEnabledItem.getValue(),
        trackingEnabledItem.getValue(),
        excludeLocalAddressesItem.getValue(),
        excludedSitesItem.getValue(),
    ]);

    return {
        toasterEnabled,
        toasterThreshold,
        cacheTTL,
        advancedView,
        hoverPreviewEnabled,
        trackingEnabled,
        excludeLocalAddresses,
        excludedSites: sanitizeExcludedSites(rawExcludedSites),
    };
}

export async function saveSettings(settings: Partial<SettingsMap>): Promise<void> {
    const updates: Promise<void>[] = [];

    if (settings.toasterEnabled !== undefined) {
        updates.push(toasterEnabledItem.setValue(settings.toasterEnabled));
    }
    if (settings.toasterThreshold !== undefined) {
        updates.push(toasterThresholdItem.setValue(settings.toasterThreshold));
    }
    if (settings.cacheTTL !== undefined) {
        updates.push(cacheTTLItem.setValue(settings.cacheTTL));
    }
    if (settings.advancedView !== undefined) {
        updates.push(advancedViewItem.setValue(settings.advancedView));
    }
    if (settings.hoverPreviewEnabled !== undefined) {
        updates.push(hoverPreviewEnabledItem.setValue(settings.hoverPreviewEnabled));
    }
    if (settings.trackingEnabled !== undefined) {
        updates.push(trackingEnabledItem.setValue(settings.trackingEnabled));
    }
    if (settings.excludeLocalAddresses !== undefined) {
        updates.push(excludeLocalAddressesItem.setValue(settings.excludeLocalAddresses));
    }
    if (settings.excludedSites !== undefined) {
        updates.push(excludedSitesItem.setValue(sanitizeExcludedSites(settings.excludedSites)));
    }

    await Promise.all(updates);
}

export async function getPopupIncludeAudio(): Promise<boolean> {
    return popupIncludeAudioItem.getValue();
}

export async function setPopupIncludeAudio(includeAudio: boolean): Promise<void> {
    await popupIncludeAudioItem.setValue(includeAudio);
}

export function watchSettings(onChange: (settings: SettingsMap) => void): () => void {
    let active = true;
    let version = 0;

    const notify = () => {
        if (!active) return;
        const currentVersion = ++version;
        void (async () => {
            try {
                const settings = await getSettings();
                if (!active || currentVersion !== version) return;
                onChange(settings);
            } catch (err) {
                console.error("Failed to read updated settings", err);
            }
        })();
    };

    const unwatchers = SETTINGS_ITEMS.map((item) => item.watch(notify));

    return () => {
        active = false;
        for (const unwatch of unwatchers) {
            unwatch();
        }
    };
}
