import { usePlatformTotals } from "@hooks/useUsage";
import { getUsageNumber } from "@shared/domain/usageAggregation";

import type { SiteUsage } from "@/db";

import ClearUsageButton from "./clearUsageButton";
import { ExportPngBtn } from "./exportPngBtn";
import { ExportToJsonBtn } from "./exportToJsonBtn";
import { ImportJson } from "./importJson";

export function FooterBtns({
    usage,
    setError,
}: {
    usage: SiteUsage[];
    setError: React.Dispatch<React.SetStateAction<Error | undefined>>;
}) {
    const { data: watchedTotals } = usePlatformTotals({ type: "range", range: "lifetime" });
    const hasSiteUsage = getUsageNumber(usage) > 0;
    const hasWatchHistory = Boolean(watchedTotals?.length);

    return (
        <div className="mt-2.5 flex items-center gap-1">
            <div className="flex-3">
                <ClearUsageButton isEmpty={!hasSiteUsage && !hasWatchHistory} />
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
        </div>
    );
}
