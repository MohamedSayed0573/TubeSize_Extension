import { describe, expect, test } from "bun:test";

import { getSettings, saveSettings } from "@shared/extension/settings";
import CONFIG from "@shared/utils/constants";

import { getPopupPrefs, savePopupPrefs } from "@/ui/popupPrefs";

describe("settings", () => {
    test("returns default values when sync storage is empty", async () => {
        expect(await getSettings()).toEqual({
            toasterEnabled: CONFIG.DEFAULT_TOASTER_ENABLED,
            toasterThreshold: CONFIG.DEFAULT_TOASTER_THRESHOLD,
            cacheTTL: CONFIG.DEFAULT_CACHE_TTL,
            advancedView: CONFIG.DEFAULT_ADVANCED_VIEW,
            hoverPreviewEnabled: CONFIG.DEFAULT_HOVER_PREVIEW_ENABLED,
        });
        expect(await getPopupPrefs()).toEqual({ includeAudio: CONFIG.DEFAULT_INCLUDE_AUDIO });
    });

    test("persists partial updates without clobbering other settings", async () => {
        await saveSettings({ toasterEnabled: false, toasterThreshold: 750 });
        await saveSettings({
            advancedView: true,
            cacheTTL: 3600,
            hoverPreviewEnabled: false,
        });

        expect(await getSettings()).toEqual({
            toasterEnabled: false,
            toasterThreshold: 750,
            cacheTTL: 3600,
            advancedView: true,
            hoverPreviewEnabled: false,
        });

        await savePopupPrefs({ includeAudio: false });
        expect(await getPopupPrefs()).toEqual({ includeAudio: false });
    });
});
