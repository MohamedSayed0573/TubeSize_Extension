import { usePlatformTotals } from "@hooks/useUsage";
import { getTotalBytes, sumDaysTraffic } from "@shared/domain/traffic";
import { DEV_TOOLS_ENABLED } from "@shared/extension/devTools";

import type { SiteUsage } from "@/db";

import ClearUsageButton from "./clearUsageButton";
import { ExportPngBtn } from "./exportPngBtn";
import { ExportToJsonBtn } from "./exportToJsonBtn";
import { FillSampleUsageButton } from "./fillSampleUsageButton";
import { ImportJson } from "./importJson";

export function FooterBtns({
    usage,
    setError,
}: {
    usage: SiteUsage[];
    setError: React.Dispatch<React.SetStateAction<Error | undefined>>;
}) {
    const { data: watchedTotals } = usePlatformTotals({ type: "range", range: "lifetime" });
    const hasSiteUsage = getTotalBytes(sumDaysTraffic(usage ?? [])) > 0;
    const hasWatchHistory = Boolean(watchedTotals?.length);
    const hasUsage = hasSiteUsage || hasWatchHistory;

    return (
        <div className="mt-2.5 flex items-center gap-1">
            <div className="flex-3">
                <ClearUsageButton isEmpty={!hasUsage} />
            </div>
            <div className="flex-1">
                <ExportPngBtn usage={usage} setError={setError} />
            </div>
            <div className="flex-1">
                <ExportToJsonBtn isEmpty={!hasSiteUsage} setError={setError} />
            </div>
            <div className="flex-1">
                <ImportJson setError={setError} />
            </div>
            {DEV_TOOLS_ENABLED && (
                <div className="flex-1">
                    <FillSampleUsageButton hasUsage={hasUsage} setError={setError} />
                </div>
            )}
        </div>
    );
}
