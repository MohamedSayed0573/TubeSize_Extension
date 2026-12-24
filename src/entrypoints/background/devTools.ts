import { buildSampleUsage } from "@shared/domain/sampleUsage";

import { refreshUsageBadge } from "@/badge";
import { putUsageRecords } from "@/db";
import { onBackgroundMessage } from "@/messaging";

import { respondToExtensionPage } from "./rpcRouter";
import type { UsageTracker } from "./usage";

const SAMPLE_USAGE_DAYS = 90;

export async function fillSampleUsage(usageTracker: UsageTracker): Promise<null> {
    await usageTracker.clearUsage();
    await putUsageRecords(buildSampleUsage(SAMPLE_USAGE_DAYS));
    await refreshUsageBadge();
    return null;
}

export function attachDevTools(usageTracker: UsageTracker): void {
    onBackgroundMessage("fillSampleUsage", ({ sender }) =>
        respondToExtensionPage(sender, () => fillSampleUsage(usageTracker)),
    );
}
