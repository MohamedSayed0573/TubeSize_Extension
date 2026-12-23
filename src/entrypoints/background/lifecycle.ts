import { chromeNavigate, isFirefox } from "@shared/extension/browser";
import { clearMediaCache } from "@shared/extension/mediaCache";
import { ensureReviewFirstSeenAt } from "@shared/extension/reviewPrompt";
import { getNextLocalMidnightMs } from "@shared/utils/dateUtils";

import { refreshUsageBadge } from "@/badge";

import { runMigrations } from "./migrations";

export const MIDNIGHT_BADGE_ALARM = "tubesize-midnight-badge-rollover";

interface BackgroundLifecycleDeps {
    refreshBadge?: () => Promise<void>;
}

export async function scheduleMidnightBadgeRollover(now: Date = new Date()): Promise<number> {
    const when = getNextLocalMidnightMs(now);
    await chrome.alarms.create(MIDNIGHT_BADGE_ALARM, { when });
    return when;
}

export function setupBackgroundLifecycle(deps: BackgroundLifecycleDeps = {}): void {
    const refreshBadge = deps.refreshBadge ?? refreshUsageBadge;

    async function syncBadgeAndSchedule() {
        try {
            await refreshBadge();
        } catch (err) {
            console.error("Failed to refresh usage badge:", err);
        }

        try {
            await scheduleMidnightBadgeRollover(new Date());
        } catch (err) {
            console.error("Failed to schedule midnight badge rollover:", err);
        }
    }

    async function handleInstalled(details: chrome.runtime.InstalledDetails) {
        // Firefox shows the toolbar icon by default, so its users have nothing to pin.
        if (details.reason === "install" && !isFirefox()) chromeNavigate({ page: "welcome" });

        if (details.reason === "install" || details.reason === "update") {
            try {
                await clearMediaCache();
            } catch (err) {
                console.error("Failed to clear caches after install/update", err);
            }

            if (details.reason === "install") {
                try {
                    await ensureReviewFirstSeenAt();
                } catch (err) {
                    console.error("Failed to record initial install timestamp", err);
                }
            }

            if (details.reason === "update") {
                await runMigrations();
            }
        }

        await syncBadgeAndSchedule();
    }

    chrome.runtime.onStartup.addListener(() => {
        void syncBadgeAndSchedule();
    });
    chrome.runtime.onInstalled.addListener((details) => {
        void handleInstalled(details);
    });
    chrome.alarms.onAlarm.addListener((alarm) => {
        if (alarm.name !== MIDNIGHT_BADGE_ALARM) return;
        void syncBadgeAndSchedule();
    });
}
