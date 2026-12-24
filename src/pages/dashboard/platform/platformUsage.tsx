import type { PlatformId, UsageScope } from "@app-types/types";
import { usePlatformWatchReport } from "@hooks/useUsage";
import CustomDateRangePicker from "@pages/dashboard/shared/customDateRangePicker";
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
    const label = getPlatformDisplayName(platform);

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
                    <div className="flex min-w-0 flex-wrap items-center justify-center gap-2.5">
                        <h1 className="max-w-full truncate">{getTitle(scope, platform)}</h1>
                        <CustomDateRangePicker scope={scope} onScopeChange={changeScope} />
                    </div>
                }
                totalDataUsage={totalDataUsage}
            />
            <div className="flex flex-1 flex-col bg-neutral-950 p-8">
                <div className="mb-4 flex flex-wrap items-center gap-4">
                    <PlatformLogo platform={platform} />
                    <h2 className="font-mono text-xl font-bold text-stone-100">{label}</h2>
                    <span className="rounded-full border border-neutral-800 bg-neutral-900 px-3 py-1 font-mono text-xs text-stone-400">
                        {rows.length === 0
                            ? t("dashboard_noVideos")
                            : tPlural("dashboard_videosCount", rows.length, [rows.length])}
                    </span>
                </div>

                <div className="flex flex-1 flex-col overflow-hidden rounded-2xl border border-neutral-800 bg-neutral-900">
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
            </div>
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
