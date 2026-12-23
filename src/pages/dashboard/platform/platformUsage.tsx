import type { PlatformId, UsageScope } from "@app-types/types";
import { usePlatformWatchReport } from "@hooks/useUsage";
import CustomDateRangePicker from "@pages/dashboard/shared/customDateRangePicker";
import DashboardBody from "@pages/dashboard/shared/dashboardBody";
import DashboardHeader from "@pages/dashboard/shared/dashboardHeader";
import { ToolbarSelect } from "@pages/dashboard/shared/tableToolbar";
import { getPlatformDisplayName, isPlatformId } from "@shared/domain/platformUrl";
import {
    buildPlatformPath,
    formatScopeParam,
    parseScopeSearch,
    withScopeSearch,
} from "@shared/extension/routes";
import CONFIG from "@shared/utils/constants";
import { formatDate } from "@shared/utils/format";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router";

import { t, tPlural } from "@/i18n/t";

import DashboardNotFound from "../shared/notFound";
import { PlatformLogo } from "./platformLogos";
import VideosTable from "./videosTable";
import VideosTableSkeleton from "./videosTableSkeleton";

function PlatformUsageContent({ platform, scope }: { platform: PlatformId; scope: UsageScope }) {
    const { data: rows, isPending } = usePlatformWatchReport(platform, scope);
    const navigate = useNavigate();
    const [, setSearchParams] = useSearchParams();
    const { search } = useLocation();

    if (isPending) return <VideosTableSkeleton />;

    const totalDataUsage = rows.reduce((sum, current) => sum + current.usage, 0);

    const changeScope = (next: UsageScope) => {
        setSearchParams((prev) => withScopeSearch(prev, next));
    };
    const changePlatform = (next: PlatformId) => {
        void navigate({ pathname: buildPlatformPath(next), search });
    };

    return (
        <>
            <DashboardHeader
                titleContent={
                    <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                        <h1 className="max-w-full truncate">{getTitle(scope, platform)}</h1>
                        <CustomDateRangePicker scope={scope} onScopeChange={changeScope} />
                    </div>
                }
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
                <div className="border-dash-border bg-dash-surface flex flex-1 flex-col overflow-hidden rounded-xl border">
                    <VideosTable
                        rows={rows}
                        platform={platform}
                        pageResetKey={`${platform}:${formatScopeParam(scope)}`}
                        filters={
                            <ToolbarSelect
                                label={t("dashboard_filter_platform")}
                                value={platform}
                                options={CONFIG.PLATFORMS.map((id) => ({
                                    value: id,
                                    label: getPlatformDisplayName(id),
                                }))}
                                onValueChange={changePlatform}
                            />
                        }
                    />
                </div>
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
    if (scope.type === "custom") return formatDate([scope.from, scope.to]);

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
    if (scope.type === "custom") {
        return t("dashboard_titleOnPlatformCustom", [formatDate([scope.from, scope.to]), label]);
    }

    return t("dashboard_titleOnPlatformDate", [formatDate(scope.date), label]);
}
