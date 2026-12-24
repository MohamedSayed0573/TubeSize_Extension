import { Skeleton } from "@components/ui/skeleton";

import { t, tPlural } from "@/i18n/t";

import DashboardBanner from "./dashboardBanner";
import { StatsRow } from "./statsRow";

const BAR_HEIGHTS = [45, 70, 30, 85, 55, 95, 40, 65, 75, 35, 90, 50];

function ChartSkeleton() {
    return (
        <div className="flex flex-1 flex-col rounded-lg border border-neutral-800 bg-neutral-900 px-5 pt-3.5">
            <div className="mb-2.5 flex items-center justify-between">
                <span className="text-base font-bold text-stone-200">
                    {t("dashboard_dataUsagePerDay")}
                </span>
                <span className="flex items-center gap-2 rounded-xl border border-teal-400 px-2 py-1 font-mono text-sm text-teal-400">
                    <Skeleton className="h-4 w-6" />
                    {tPlural("dashboard_days", 30)}
                </span>
            </div>

            <div className="flex min-h-80 flex-1 flex-col">
                <div className="flex flex-1 items-end justify-around gap-2 border-b border-dashed border-white/4">
                    {BAR_HEIGHTS.map((height) => (
                        <Skeleton
                            key={height}
                            className="max-w-9.5 flex-1 rounded-t-[10px]"
                            style={{ height: `${height}%` }}
                        />
                    ))}
                </div>
                <div className="flex justify-around pt-2 font-mono text-xs text-neutral-500">
                    {BAR_HEIGHTS.map((height) => (
                        <Skeleton key={height} className="h-3 max-w-9.5 flex-1" />
                    ))}
                </div>
            </div>
        </div>
    );
}

export function DashboardSkeleton() {
    return (
        <>
            <DashboardBanner />
            <div className="flex flex-1 flex-col bg-neutral-950/70 px-6 pt-1 pb-3.5">
                <StatsRow usage={undefined} />
                <ChartSkeleton />
                <Skeleton className="mt-2.5 h-8 w-full" />
            </div>
        </>
    );
}
