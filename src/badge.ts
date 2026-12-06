import { formatBadge } from "@lib/format";
import { getTrackingEnabled } from "@lib/trackingPolicy";

import { getSiteUsage } from "@/db";

export const PAUSED_BADGE_TEXT = "OFF";
export const PAUSED_BADGE_COLOR = "rgb(217, 119, 6)";
export const ACTIVE_BADGE_COLOR = "rgb(102, 126, 234)";

export async function refreshUsageBadge() {
    if (!(await getTrackingEnabled())) {
        await setBadge(PAUSED_BADGE_TEXT, PAUSED_BADGE_COLOR);
        return;
    }

    const siteUsage = await getSiteUsage();
    if (!(await getTrackingEnabled())) {
        return;
    }

    let totalBytes = 0;
    if (siteUsage) {
        for (const bytes of Object.values(siteUsage.usage)) {
            totalBytes += bytes;
        }
    }
    await setBadge(totalBytes > 0 ? formatBadge(totalBytes) : "", ACTIVE_BADGE_COLOR);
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
