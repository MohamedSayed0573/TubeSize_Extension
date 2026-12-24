import type { UsageScope } from "@app-types/types";
import { useSiteUsage } from "@hooks/useUsage";
import VideosTableSkeleton from "@pages/dashboard/platform/videosTableSkeleton";
import DashboardHeader from "@pages/dashboard/shared/dashboardHeader";
import ScopeSelect from "@pages/dashboard/shared/scopeSelect";
import { getUsageNumber } from "@shared/domain/usageAggregation";
import { buildScopePath, formatScopeParam, parseScopeParam } from "@shared/extension/routes";
import { getLastNDays } from "@shared/utils/dateUtils";
import { formatDate } from "@shared/utils/format";
import { useLocation, useNavigate, useParams } from "react-router";

import { t } from "@/i18n/t";

import DashboardNotFound from "../shared/notFound";
import AllSitesTable from "./allSitesTable";
import PlatformCards from "./platformCards";

function getTitle(scope: UsageScope): string {
    if (scope.type === "range") {
        switch (scope.range) {
            case "today": {
                return formatDate(getLastNDays(1));
            }
            case "week": {
                return formatDate(getLastNDays(7));
            }
            case "month": {
                return formatDate(getLastNDays(30));
            }
            case "lifetime": {
                return t("dashboard_lifetime");
            }
        }
    }
    return formatDate(scope.date);
}

function ScopePageContent({ scope }: { scope: UsageScope }) {
    const { data: usage, isPending } = useSiteUsage(scope);
    const navigate = useNavigate();
    const { search } = useLocation();

    if (isPending) return <VideosTableSkeleton />;

    const changeScope = (next: UsageScope) => {
        void navigate({ pathname: buildScopePath(next), search });
    };

    return (
        <>
            <DashboardHeader title={getTitle(scope)} totalDataUsage={getUsageNumber(usage)} />
            <div className="flex flex-1 flex-col gap-1 bg-neutral-950/70 pt-1">
                <PlatformCards scope={scope} />
                <AllSitesTable
                    usage={usage}
                    pageResetKey={formatScopeParam(scope)}
                    filters={<ScopeSelect scope={scope} onScopeChange={changeScope} />}
                />
            </div>
        </>
    );
}

export default function ScopePage() {
    const { date } = useParams();
    const scope = parseScopeParam(date);

    if (!scope) return <DashboardNotFound />;

    return <ScopePageContent scope={scope} />;
}
