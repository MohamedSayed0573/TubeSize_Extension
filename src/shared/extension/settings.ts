import type { SettingsMap } from "@app-types/types";
import CONFIG from "@shared/utils/constants";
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

// Device-scoped, expires on its own, so it stays out of the synced SettingsMap.
const TOASTER_SNOOZED_UNTIL = storage.defineItem<number>("local:toasterSnoozedUntil", {
    fallback: 0,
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
        if (settings.toasterEnabled) {
            updates.push(TOASTER_SNOOZED_UNTIL.setValue(0));
        }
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

export async function isToasterSnoozed(now = Date.now()): Promise<boolean> {
    return now < (await TOASTER_SNOOZED_UNTIL.getValue());
}

export async function snoozeToaster(now = Date.now()): Promise<void> {
    await TOASTER_SNOOZED_UNTIL.setValue(now + CONFIG.TOASTER_SNOOZE_MS);
}

export function watchSettings(callback: () => void): () => void {
    const unwatchers = Object.values(SETTINGS_ITEMS).map((item) => item.watch(() => callback()));

    return () => {
        for (const unwatch of unwatchers) {
            unwatch();
        }
    };
}
