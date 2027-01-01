import type { PlatformId, SiteKey, UsageScope } from "@app-types/types";
import { isVideoKey, toVideoKey } from "@shared/domain/platformUrl";
import {
    getPlatformUsageTotals,
    getPlatformWatchReport,
    getScopedSiteUsage,
    getSiteDailyUsage,
    getTodayUsageSummary,
} from "@shared/domain/usage";
import { isMetadataMissingOrInvalid, type PlatformWatchRow } from "@shared/domain/usageAggregation";
import { useEffect } from "react";

import { sendBackgroundMessage } from "@/messaging";

import { scopeDepKey, useCurrentDateKey, useLiveDbQuery } from "./useLiveDbQuery";

export function useSiteUsage(scope?: UsageScope) {
    const today = useCurrentDateKey();
    return useLiveDbQuery(() => getScopedSiteUsage(scope, today), [scopeDepKey(scope, today)]);
}

export function useTodayUsageSummary(siteKey?: SiteKey) {
    const today = useCurrentDateKey();
    return useLiveDbQuery(() => getTodayUsageSummary(siteKey, today), [siteKey, today]);
}

export function useSiteDailyUsage(siteKey: SiteKey) {
    const today = useCurrentDateKey();
    return useLiveDbQuery(() => getSiteDailyUsage(siteKey, today), [siteKey, today]);
}

export function usePlatformTotals(scope: UsageScope) {
    const today = useCurrentDateKey();
    return useLiveDbQuery(() => getPlatformUsageTotals(scope, today), [scopeDepKey(scope, today)]);
}

export function usePlatformWatchReport(platform: PlatformId, scope: UsageScope) {
    const today = useCurrentDateKey();
    return useLiveDbQuery(
        () => getPlatformWatchReport(platform, scope, today),
        [platform, scopeDepKey(scope, today)],
    );
}

export function useWatchHistoryMetadataBackfill(
    platform: PlatformId,
    rows: readonly PlatformWatchRow[],
): void {
    const keys = [
        ...new Set(
            rows
                .filter((row) => isMetadataMissingOrInvalid(row))
                .map((row) => toVideoKey(platform, row.mediaId)),
        ),
    ];
    const keySignature = keys.join("\0");

    useEffect(() => {
        if (!keySignature) return;
        const videoKeys = keySignature.split("\0").filter(isVideoKey);
        if (videoKeys.length === 0) return;
        void sendBackgroundMessage("backfillVideoMetadata", { videoKeys }).catch(() => {});
    }, [keySignature]);
}
