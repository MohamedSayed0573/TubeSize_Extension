import CONFIG from "@shared/utils/constants";
import { storage } from "@wxt-dev/storage";

export type PopupPreferences = {
    includeAudio: boolean;
};

const POPUP_PREF_ITEMS = {
    includeAudio: storage.defineItem<boolean>("sync:includeAudio", {
        fallback: CONFIG.DEFAULT_INCLUDE_AUDIO,
    }),
} satisfies { [K in keyof PopupPreferences]: { getValue(): Promise<PopupPreferences[K]> } };

export async function getPopupPrefs(): Promise<PopupPreferences> {
    const includeAudio = await POPUP_PREF_ITEMS.includeAudio.getValue();
    return { includeAudio };
}

export async function savePopupPrefs(prefs: Partial<PopupPreferences>): Promise<void> {
    const updates: Promise<void>[] = [];

    if (prefs.includeAudio !== undefined) {
        updates.push(POPUP_PREF_ITEMS.includeAudio.setValue(prefs.includeAudio));
    }

    await Promise.all(updates);
}

export function watchPopupPrefs(callback: () => void): () => void {
    const unwatchers = Object.values(POPUP_PREF_ITEMS).map((item) => item.watch(() => callback()));

    return () => {
        for (const unwatch of unwatchers) {
            unwatch();
        }
    };
}
