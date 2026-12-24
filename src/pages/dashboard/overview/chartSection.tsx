import { Skeleton } from "@components/ui/skeleton";
import { buildScopePath, DASHBOARD_ROUTES } from "@shared/extension/routes";
import { cn } from "@shared/utils/utils";
import { CalendarDays, Database, Globe, type LucideIcon } from "lucide-react";
import { lazy, Suspense } from "react";
import { NavLink, useNavigate } from "react-router";

import type { SiteUsage } from "@/db";
import { t, tPlural } from "@/i18n/t";

import { Chart as ChartDaily } from "../chart/chart";
import CustomDateRangePicker from "../shared/customDateRangePicker";
import NoUsageData from "../shared/noUsageData";

const ChartSites = lazy(async () => import("../chart/chartSites"));

function ChartFallback() {
    return (
        <div className="my-2 flex min-h-60 flex-1 flex-col rounded-lg bg-[#1d1d1d] p-3">
            <Skeleton className="min-h-60 flex-1" />
        </div>
    );
}

function ChartSwitchBtn({
    to,
    icon: Icon,
    label,
}: {
    to: string;
    icon: LucideIcon;
    label: string;
}) {
    return (
        <NavLink
            to={to}
            className={({ isActive }) =>
                cn(
                    "flex gap-1 rounded-md px-2 py-1.5 text-[11px] font-semibold ring-0 transition-colors",
                    isActive ? "bg-zinc-700 text-zinc-100" : "text-zinc-500 hover:text-zinc-200",
                )
            }
        >
            <Icon className="size-4" />
            {label}
        </NavLink>
    );
}

export function UsageChartSection({
    usage,
    chart,
}: {
    usage: SiteUsage[];
    chart: "daily" | "sites";
}) {
    const navigate = useNavigate();

    if (usage.length === 0) {
        return <NoUsageData message={t("dashboard_overviewEmpty")} />;
    }

    const dayCount = usage.length;
    return (
        <div className="flex min-h-0 flex-1 flex-col rounded-lg border border-white/8 bg-[#1d1d1d] px-4 pt-3.5">
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-1">
                    <span className="flex items-center justify-center rounded-md bg-emerald-500/10 p-1 text-emerald-400">
                        <Database className="size-4" />
                    </span>
                    <h2 className="text-base font-bold text-stone-200">
                        {t(
                            chart === "daily"
                                ? "dashboard_dataUsagePerDay"
                                : "dashboard_dataUsagePerSite",
                        )}
                    </h2>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                    <div className="flex rounded-md border border-white/8 bg-black/20 p-0.5">
                        <ChartSwitchBtn
                            label={t("dashboard_byDay")}
                            to={DASHBOARD_ROUTES.daily}
                            icon={CalendarDays}
                        />
                        <ChartSwitchBtn
                            label={t("dashboard_bySite")}
                            to={DASHBOARD_ROUTES.sites}
                            icon={Globe}
                        />
                    </div>
                    <CustomDateRangePicker
                        scope="overview"
                        onScopeChange={(scope) => {
                            void navigate(buildScopePath(scope));
                        }}
                    />
                    <div className="flex items-center gap-1.5 rounded-md border border-teal-400/20 bg-teal-400/10 px-2 py-1">
                        <CalendarDays className="size-3.5 text-teal-400" />
                        <span className="font-mono text-sm font-semibold text-teal-300">
                            {dayCount}
                        </span>
                        <span className="text-sm text-teal-400/70">
                            {tPlural("dashboard_days", dayCount)}
                        </span>
                    </div>
                </div>
            </div>

            <Suspense fallback={<ChartFallback />}>
                {chart === "daily" ? <ChartDaily usage={usage} /> : <ChartSites usage={usage} />}
            </Suspense>
        </div>
    );
}
