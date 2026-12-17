import { Skeleton } from "@components/ui/skeleton";
import { DASHBOARD_ROUTES } from "@shared/extension/routes";
import { cn } from "@shared/utils/utils";
import { CalendarDays, Globe, type LucideIcon } from "lucide-react";
import { lazy, Suspense } from "react";
import { NavLink } from "react-router";

import type { SiteUsage } from "@/db";
import { t, tPlural } from "@/i18n/t";

import { Chart as ChartDaily } from "../chart/chart";
import NoUsageData from "../shared/noUsageData";

const ChartSites = lazy(async () => import("../chart/chartSites"));

export const CHART_PANEL_CLASS =
    "flex flex-col rounded-xl border border-dash-border bg-dash-surface p-5";

function ChartFallback() {
    return (
        <div className="flex flex-col pt-4">
            <Skeleton className="h-[clamp(18rem,calc(100vh-26rem),34rem)] w-full" />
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
                    "focus-visible:outline-dash-accent/60 flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2",
                    isActive
                        ? "bg-dash-surface-raised ring-dash-border-strong text-zinc-50 shadow-sm ring-1"
                        : "text-zinc-400 hover:text-zinc-100",
                )
            }
        >
            <Icon className="size-3.5" aria-hidden="true" />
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
    if (usage.length === 0) {
        return <NoUsageData />;
    }

    const dayCount = usage.length;
    return (
        <section className={CHART_PANEL_CLASS}>
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-col gap-0.5">
                    <h2 className="text-sm font-semibold text-zinc-100">
                        {t(
                            chart === "daily"
                                ? "dashboard_dataUsagePerDay"
                                : "dashboard_dataUsagePerSite",
                        )}
                    </h2>
                    <span className="text-xs text-zinc-400">
                        <span className="font-mono tabular-nums">{dayCount}</span>{" "}
                        {tPlural("dashboard_days", dayCount)}
                    </span>
                </div>
                <div className="border-dash-border bg-dash-bg flex rounded-lg border p-0.5">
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
            </div>

            <Suspense fallback={<ChartFallback />}>
                {chart === "daily" ? <ChartDaily usage={usage} /> : <ChartSites usage={usage} />}
            </Suspense>
        </section>
    );
}
