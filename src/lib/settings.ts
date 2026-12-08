import type { SettingsMap } from "@app-types/types";
import CONFIG from "@lib/constants";
import { storage } from "@wxt-dev/storage";

const SETTINGS_ITEMS = {
    toasterEnabled: storage.defineItem<boolean>("sync:toasterEnabled", {
        fallback: CONFIG.DEFAULT_TOASTER_ENABLED,
    }),
    toasterThreshold: storage.defineItem<number>("sync:toasterThreshold", {
        fallback: CONFIG.DEFAULT_TOASTER_THRESHOLD,
    }),
    cacheTTL: storage.defineItem<number>("sync:cacheTTL", {
        fallback: CONFIG.DEFAULT_CACHE_TTL,
    }),
    advancedView: storage.defineItem<boolean>("sync:advancedView", {
        fallback: CONFIG.DEFAULT_ADVANCED_VIEW,
    }),
    hoverPreviewEnabled: storage.defineItem<boolean>("sync:hoverPreviewEnabled", {
        fallback: CONFIG.DEFAULT_HOVER_PREVIEW_ENABLED,
    }),
} satisfies { [K in keyof SettingsMap]: { getValue(): Promise<SettingsMap[K]> } };

const popupIncludeAudioItem = storage.defineItem<boolean>("sync:includeAudio", {
    fallback: CONFIG.DEFAULT_INCLUDE_AUDIO,
});

export async function getSettings(): Promise<SettingsMap> {
    const [toasterEnabled, toasterThreshold, cacheTTL, advancedView, hoverPreviewEnabled] =
        await Promise.all([
            SETTINGS_ITEMS.toasterEnabled.getValue(),
            SETTINGS_ITEMS.toasterThreshold.getValue(),
            SETTINGS_ITEMS.cacheTTL.getValue(),
            SETTINGS_ITEMS.advancedView.getValue(),
            SETTINGS_ITEMS.hoverPreviewEnabled.getValue(),
        ]);

    return {
        toasterEnabled,
        toasterThreshold,
        cacheTTL,
        advancedView,
        hoverPreviewEnabled,
    };
}

export async function saveSettings(settings: Partial<SettingsMap>): Promise<void> {
    const updates: Promise<void>[] = [];

    if (settings.toasterEnabled !== undefined) {
        updates.push(SETTINGS_ITEMS.toasterEnabled.setValue(settings.toasterEnabled));
    }
    if (settings.toasterThreshold !== undefined) {
        updates.push(SETTINGS_ITEMS.toasterThreshold.setValue(settings.toasterThreshold));
    }
    if (settings.cacheTTL !== undefined) {
        updates.push(SETTINGS_ITEMS.cacheTTL.setValue(settings.cacheTTL));
    }
    if (settings.advancedView !== undefined) {
        updates.push(SETTINGS_ITEMS.advancedView.setValue(settings.advancedView));
    }
    if (settings.hoverPreviewEnabled !== undefined) {
        updates.push(SETTINGS_ITEMS.hoverPreviewEnabled.setValue(settings.hoverPreviewEnabled));
    }

    await Promise.all(updates);
}

export function watchSettings(callback: () => void): () => void {
    const unwatchers = Object.values(SETTINGS_ITEMS).map((item) => item.watch(() => callback()));

    return () => {
        for (const unwatch of unwatchers) {
            unwatch();
        }
    };
}

export async function getPopupIncludeAudio(): Promise<boolean> {
    return popupIncludeAudioItem.getValue();
}

export async function setPopupIncludeAudio(includeAudio: boolean): Promise<void> {
    await popupIncludeAudioItem.setValue(includeAudio);
}
