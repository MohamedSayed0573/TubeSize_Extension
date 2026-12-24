import { getTrackingEnabled } from "@shared/domain/trackingPolicy";
import { sumOriginBytes } from "@shared/domain/usageAggregation";
import { formatBadge } from "@shared/utils/format";

import { getSiteUsage } from "@/db";

export const PAUSED_BADGE_TEXT = "OFF";
export const PAUSED_BADGE_COLOR = "rgb(217, 119, 6)";
export const ACTIVE_BADGE_COLOR = "rgb(102, 126, 234)";

let activeRefresh: Promise<void> | undefined;
let refreshPending = false;

async function runRefreshUsageBadge() {
    if (!(await getTrackingEnabled())) {
        await setBadge(PAUSED_BADGE_TEXT, PAUSED_BADGE_COLOR);
        return;
    }

    const siteUsage = await getSiteUsage();
    if (!(await getTrackingEnabled())) {
        await setBadge(PAUSED_BADGE_TEXT, PAUSED_BADGE_COLOR);
        return;
    }

    const totalBytes = siteUsage ? sumOriginBytes(siteUsage.usage) : 0;
    await setBadge(totalBytes > 0 ? formatBadge(totalBytes) : "", ACTIVE_BADGE_COLOR);
}

export function refreshUsageBadge(): Promise<void> {
    if (activeRefresh) {
        refreshPending = true;
        return activeRefresh;
    }

    activeRefresh = (async () => {
        try {
            do {
                refreshPending = false;
                try {
                    // eslint-disable-next-line no-await-in-loop -- badge refreshes must execute sequentially so the latest state wins
                    await runRefreshUsageBadge();
                } catch (err) {
                    if (!refreshPending) throw err;
                }
            } while (refreshPending);
        } finally {
            activeRefresh = undefined;
        }
    })();

    return activeRefresh;
}

async function setBadge(text: string, color: string, tabId?: number) {
    await chrome.action.setBadgeText({
        tabId,
        text,
    });
    await chrome.action.setBadgeBackgroundColor({
        tabId,
        color,
    });
}
