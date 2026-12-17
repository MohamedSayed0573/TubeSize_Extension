import { Skeleton } from "@components/ui/skeleton";
import { buildRangePath } from "@shared/extension/routes";
import { Link } from "react-router";

import { t } from "@/i18n/t";

import { CHART_PANEL_CLASS } from "./chartSection";
import ClearUsageButton from "./clearUsageButton";
import { STAT_CARD_CLASS, STAT_CARDS } from "./statCards";
import { StatLabel } from "./statsRow";

const BAR_HEIGHTS = [45, 70, 30, 85, 55, 95, 40, 65, 75, 35, 90, 50];

function ChartSkeleton() {
    return (
        <div className={CHART_PANEL_CLASS}>
            <div className="flex flex-col gap-1.5">
                <span className="text-sm font-semibold text-zinc-100">
                    {t("dashboard_dataUsagePerDay")}
                </span>
                <Skeleton className="h-3 w-16" />
            </div>

            <div className="flex h-[clamp(18rem,calc(100vh-26rem),34rem)] flex-col pt-4">
                <div className="border-dash-border flex flex-1 items-end justify-around gap-2 border-b border-dashed">
                    {BAR_HEIGHTS.map((height) => (
                        <Skeleton
                            key={height}
                            className="max-w-9 flex-1 rounded-t-md"
                            style={{ height: `${height}%` }}
                        />
                    ))}
                </div>
                <div className="flex justify-around gap-2 pt-2">
                    {BAR_HEIGHTS.map((height) => (
                        <Skeleton key={height} className="h-3 max-w-9 flex-1" />
                    ))}
                </div>
            </div>
        </div>
    );
}

export function DashboardSkeleton() {
    return (
        <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 px-6 py-6">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                {STAT_CARDS.map(({ range, icon }) => (
                    <Link to={buildRangePath(range)} key={range} className={STAT_CARD_CLASS}>
                        <StatLabel range={range} icon={icon} />
                        <Skeleton className="h-8 w-28" />
                        <Skeleton className="h-3 w-20" />
                    </Link>
                ))}
            </div>
            <ChartSkeleton />
            <div className="border-dash-border bg-dash-surface flex justify-end rounded-xl border p-2">
                <ClearUsageButton />
            </div>
        </div>
    );
}
