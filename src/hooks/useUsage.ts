import type { PlatformId, SiteKey, UsageScope } from "@app-types/types";
import { isVideoKey } from "@shared/domain/platformUrl";
import {
    getPlatformUsageTotals,
    getPlatformWatchReport,
    getScopedSiteUsage,
    getSiteDailyUsage,
    getTodayUsageSummary,
} from "@shared/domain/usage";
import type { PlatformWatchRow } from "@shared/domain/usageAggregation";
import { collectBackfillVideoKeys } from "@shared/domain/videoMetadataPolicy";
import { useEffect } from "react";

import { sendBackgroundMessage } from "@/messaging";

import { scopeDepKey, useCurrentDateKey, useLiveDbQuery } from "./useLiveDbQuery";

export function useSiteUsage(scope?: UsageScope) {
    const today = useCurrentDateKey();
    return useLiveDbQuery(() => getScopedSiteUsage(scope), [scopeDepKey(scope, today)]);
}

export function useTodayUsageSummary(siteKey?: SiteKey) {
    const today = useCurrentDateKey();
    return useLiveDbQuery(() => getTodayUsageSummary(siteKey, today), [siteKey, today]);
}

export function useSiteDailyUsage(siteKey: SiteKey) {
    return useLiveDbQuery(() => getSiteDailyUsage(siteKey), [siteKey]);
}

export function usePlatformTotals(scope: UsageScope) {
    const today = useCurrentDateKey();
    return useLiveDbQuery(() => getPlatformUsageTotals(scope), [scopeDepKey(scope, today)]);
}

export function usePlatformWatchReport(platform: PlatformId, scope: UsageScope) {
    const today = useCurrentDateKey();
    return useLiveDbQuery(
        () => getPlatformWatchReport(platform, scope),
        [platform, scopeDepKey(scope, today)],
    );
}

/**
 * Asks the background to back-fill rows whose metadata is missing or whose
 * livestream metadata has gone stale. `useLiveDbQuery` re-renders once the
 * background writes the recovered records.
 */
export function useWatchHistoryMetadataBackfill(
    platform: PlatformId,
    rows: readonly PlatformWatchRow[] | undefined,
): void {
    const keys = collectBackfillVideoKeys(platform, rows ?? []);
    const keySignature = keys.join("\0");

    useEffect(() => {
        if (!keySignature) return;
        const videoKeys = keySignature.split("\0").filter(isVideoKey);
        if (videoKeys.length === 0) return;
        void sendBackgroundMessage("backfillVideoMetadata", { videoKeys }).catch(() => {});
    }, [keySignature]);
}
