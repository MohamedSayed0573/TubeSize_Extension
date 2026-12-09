import { clearMediaCache } from "@shared/extension/mediaCache";
import { getNextLocalMidnightMs } from "@shared/utils/dateUtils";

import { refreshUsageBadge } from "@/badge";

import { runMigrations } from "./migrations";
import { backfillWatchHistoryMetadata } from "./usage";

export const MIDNIGHT_BADGE_ALARM = "tubesize-midnight-badge-rollover";
export const METADATA_BACKFILL_ALARM = "tubesize-metadata-backfill";
export const METADATA_BACKFILL_PERIOD_MINUTES = 30;

interface BackgroundLifecycleDeps {
    refreshBadge?: () => Promise<void>;
    backfillMetadata?: () => Promise<unknown>;
}

export async function scheduleMidnightBadgeRollover(now: Date = new Date()): Promise<number> {
    const when = getNextLocalMidnightMs(now);
    await chrome.alarms.create(MIDNIGHT_BADGE_ALARM, { when });
    return when;
}

async function ensureMetadataBackfillScheduled(): Promise<void> {
    try {
        await chrome.alarms.create(METADATA_BACKFILL_ALARM, {
            periodInMinutes: METADATA_BACKFILL_PERIOD_MINUTES,
        });
    } catch (err) {
        console.error("Failed to schedule metadata back-fill:", err);
    }
}

export function setupBackgroundLifecycle(deps: BackgroundLifecycleDeps = {}): void {
    const refreshBadge = deps.refreshBadge ?? refreshUsageBadge;
    const backfillMetadata = deps.backfillMetadata ?? backfillWatchHistoryMetadata;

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

    async function runMetadataBackfill() {
        try {
            await backfillMetadata();
        } catch (err) {
            console.error("Failed to back-fill video metadata:", err);
        }
    }

    async function handleInstalled(details: chrome.runtime.InstalledDetails) {
        if (details.reason === "install" || details.reason === "update") {
            try {
                await clearMediaCache();
            } catch (err) {
                console.error("Failed to clear caches after install/update", err);
            }

            if (details.reason === "update") {
                await runMigrations();
            }
        }

        await syncBadgeAndSchedule();
        await ensureMetadataBackfillScheduled();
    }

    chrome.runtime.onStartup.addListener(() => {
        void syncBadgeAndSchedule();
        void ensureMetadataBackfillScheduled();
        void runMetadataBackfill();
    });
    chrome.runtime.onInstalled.addListener((details) => {
        void handleInstalled(details);
    });
    chrome.alarms.onAlarm.addListener((alarm) => {
        if (alarm.name === METADATA_BACKFILL_ALARM) {
            void runMetadataBackfill();
            return;
        }
        if (alarm.name !== MIDNIGHT_BADGE_ALARM) return;
        void syncBadgeAndSchedule();
    });
}
