import type { PlatformId, UsageScope } from "@app-types/types";
import { usePlatformWatchReport } from "@hooks/useUsage";
import DashboardBody from "@pages/dashboard/shared/dashboardBody";
import DashboardHeader from "@pages/dashboard/shared/dashboardHeader";
import NoUsageData from "@pages/dashboard/shared/noUsageData";
import { getPlatformDisplayName, isPlatformId } from "@shared/domain/platformUrl";
import { parseScopeSearch } from "@shared/extension/routes";
import { formatDate } from "@shared/utils/format";
import { useParams, useSearchParams } from "react-router";

import { t, tPlural } from "@/i18n/t";

import DashboardNotFound from "../shared/notFound";
import { PlatformLogo } from "./platformLogos";
import VideosTable from "./videosTable";
import VideosTableSkeleton from "./videosTableSkeleton";

function PlatformUsageContent({ platform, scope }: { platform: PlatformId; scope: UsageScope }) {
    const { data: rows, isPending } = usePlatformWatchReport(platform, scope);

    if (isPending) return <VideosTableSkeleton />;

    const totalDataUsage = rows.reduce((sum, current) => sum + current.usage, 0);

    return (
        <>
            <DashboardHeader
                title={getTitle(scope, platform)}
                totalDataUsage={totalDataUsage}
                leading={<PlatformLogo platform={platform} />}
                meta={
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full border border-teal-900/60 bg-teal-950/40 px-2.5 py-0.5 text-xs font-medium text-teal-400">
                            {getScopeLabel(scope)}
                        </span>
                        <span className="border-dash-border rounded-full border px-2.5 py-0.5 text-xs text-zinc-400">
                            {rows.length === 0
                                ? t("dashboard_noVideos")
                                : tPlural("dashboard_videosCount", rows.length, [rows.length])}
                        </span>
                    </div>
                }
            />
            <DashboardBody className="flex-1">
                {rows.length === 0 ? (
                    <NoUsageData />
                ) : (
                    <div className="border-dash-border bg-dash-surface overflow-hidden rounded-xl border">
                        <VideosTable
                            key={`${platform}:${scope.type === "date" ? scope.date : scope.range}`}
                            rows={rows}
                            platform={platform}
                        />
                    </div>
                )}
            </DashboardBody>
        </>
    );
}

export default function PlatformUsage() {
    const { platformId } = useParams();
    const [searchParams] = useSearchParams();

    if (!platformId || !isPlatformId(platformId)) {
        return <DashboardNotFound />;
    }

    const scope = parseScopeSearch(searchParams);
    return <PlatformUsageContent platform={platformId} scope={scope} />;
}

function getScopeLabel(scope: UsageScope): string {
    if (scope.type === "date") return formatDate(scope.date);

    switch (scope.range) {
        case "today": {
            return t("dashboard_today");
        }
        case "week": {
            return t("dashboard_week");
        }
        case "month": {
            return t("dashboard_month");
        }
        case "lifetime": {
            return t("dashboard_lifetime");
        }
    }
}

function getTitle(scope: UsageScope, platform: PlatformId) {
    const label = getPlatformDisplayName(platform);
    if (scope.type === "range") {
        if (scope.range === "today") return t("dashboard_titleOnPlatformToday", [label]);
        if (scope.range === "week") return t("dashboard_titleOnPlatformWeek", [label]);
        if (scope.range === "month") return t("dashboard_titleOnPlatformMonth", [label]);
        return t("dashboard_titleOnPlatformLifetime", [label]);
    }

    return t("dashboard_titleOnPlatformDate", [scope.date, label]);
}
