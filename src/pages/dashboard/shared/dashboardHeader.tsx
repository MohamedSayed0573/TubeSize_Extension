import type { Traffic } from "@app-types/types";
import TrafficSplit from "@components/trafficSplit";
import { getTotalBytes } from "@shared/domain/traffic";
import { DASHBOARD_ROUTES } from "@shared/extension/routes";
import { formatBytes } from "@shared/utils/format";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";

import { t } from "@/i18n/t";

import DashboardBanner from "../overview/dashboardBanner";

type DashboardHeaderProps = {
    /** A plain number where downloads and uploads aren't known apart, as for videos. */
    totalDataUsage: number | Traffic;
    leading?: ReactNode;
    meta?: ReactNode;
    actions?: ReactNode;
} & ({ title: string; titleContent?: never } | { title?: never; titleContent: ReactNode });

export default function DashboardHeader({
    title,
    titleContent,
    totalDataUsage,
    leading,
    meta,
    actions,
}: DashboardHeaderProps) {
    const traffic = typeof totalDataUsage === "number" ? undefined : totalDataUsage;
    const totalBytes =
        typeof totalDataUsage === "number" ? totalDataUsage : getTotalBytes(totalDataUsage);

    return (
        <>
            <DashboardBanner />
            <div className="border-dash-border bg-dash-surface border-b">
                <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-6 py-5">
                    <Link
                        to={DASHBOARD_ROUTES.daily}
                        className="focus-visible:outline-dash-accent/60 flex w-fit items-center gap-1.5 rounded-md text-xs text-zinc-400 transition-colors hover:text-zinc-100 focus-visible:outline-2"
                    >
                        <ArrowLeft className="size-3.5 rtl:rotate-180" aria-hidden="true" />
                        {t("common_backToDashboard")}
                    </Link>
                    <div className="flex flex-wrap items-end gap-4">
                        <div className="flex min-w-0 items-center gap-4">
                            {leading}
                            <div className="flex min-w-0 flex-col gap-2">
                                <div className="min-w-0 text-xl font-semibold tracking-tight text-stone-100">
                                    {titleContent ?? <h1 className="truncate">{title}</h1>}
                                </div>
                                {meta}
                            </div>
                        </div>
                        <div className="ms-auto flex items-center gap-4">
                            {actions}
                            {actions && (
                                <div aria-hidden className="bg-dash-border-strong h-9 w-px" />
                            )}
                            <div className="flex flex-col items-end gap-0.5 text-end">
                                <span className="text-[11px] font-medium tracking-wider text-teal-400 uppercase">
                                    {t("dashboard_totalDataUsed")}
                                </span>
                                <span className="font-mono text-2xl font-semibold text-stone-100 tabular-nums">
                                    {formatBytes(totalBytes)}
                                </span>
                                {traffic && <TrafficSplit traffic={traffic} />}
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </>
    );
}
