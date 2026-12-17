import type { UsageScope } from "@app-types/types";
import { useSiteUsage } from "@hooks/useUsage";
import VideosTableSkeleton from "@pages/dashboard/platform/videosTableSkeleton";
import DashboardBody from "@pages/dashboard/shared/dashboardBody";
import DashboardHeader from "@pages/dashboard/shared/dashboardHeader";
import NoUsageData from "@pages/dashboard/shared/noUsageData";
import { getUsageNumber } from "@shared/domain/usageAggregation";
import { parseScopeParam } from "@shared/extension/routes";
import { getLastNDays } from "@shared/utils/dateUtils";
import { formatDate } from "@shared/utils/format";
import { useParams } from "react-router";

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

    if (isPending) return <VideosTableSkeleton />;

    if (usage.length === 0)
        return (
            <>
                <DashboardHeader title={getTitle(scope)} totalDataUsage={0} />
                <DashboardBody className="flex-1">
                    <NoUsageData />
                </DashboardBody>
            </>
        );

    return (
        <>
            <DashboardHeader title={getTitle(scope)} totalDataUsage={getUsageNumber(usage)} />
            <DashboardBody className="gap-5">
                <PlatformCards scope={scope} />
                <AllSitesTable
                    key={scope.type === "date" ? scope.date : scope.range}
                    usage={usage}
                />
            </DashboardBody>
        </>
    );
}

export default function ScopePage() {
    const { date } = useParams();
    const scope = parseScopeParam(date);

    if (!scope) return <DashboardNotFound />;

    return <ScopePageContent scope={scope} />;
}
