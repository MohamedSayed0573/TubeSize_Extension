import type { UsageRange } from "@app-types/types";
import TrafficSplit from "@components/trafficSplit";
import { Skeleton } from "@components/ui/skeleton";
import { useCurrentDateKey } from "@hooks/useLiveDbQuery";
import { getTotalBytes } from "@shared/domain/traffic";
import { summarizeRangeUsage } from "@shared/domain/usageAggregation";
import { buildRangePath } from "@shared/extension/routes";
import { formatBytes } from "@shared/utils/format";
import { cn } from "@shared/utils/utils";
import { Activity, CalendarDays, CalendarRange, ChevronRight, Database } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Link } from "react-router";

import type { SiteUsage } from "@/db";
import { type MessageKey, t } from "@/i18n/t";

const CARDS: Array<{
    range: UsageRange;
    titleKey: MessageKey;
    icon: LucideIcon;
    accentClass: string;
}> = [
    {
        range: "today",
        titleKey: "dashboard_today",
        icon: CalendarDays,
        accentClass: "bg-sky-500/10 text-sky-400",
    },
    {
        range: "week",
        titleKey: "dashboard_week",
        icon: CalendarRange,
        accentClass: "bg-emerald-500/10 text-emerald-400",
    },
    {
        range: "month",
        titleKey: "dashboard_month",
        icon: Activity,
        accentClass: "bg-violet-500/10 text-violet-400",
    },
    {
        range: "lifetime",
        titleKey: "dashboard_lifetime",
        icon: Database,
        accentClass: "bg-amber-500/10 text-amber-400",
    },
];

export function StatsRow({ usage }: { usage: SiteUsage[] | undefined }) {
    const today = useCurrentDateKey();
    const summaries = usage && summarizeRangeUsage(usage, today);

    return (
        <div className="grid grid-cols-1 gap-2 py-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {CARDS.map(({ range, titleKey, icon: Icon, accentClass }) => (
                <Link
                    key={range}
                    to={buildRangePath(range)}
                    className="group flex items-center gap-3 rounded-lg border border-white/8 bg-[#1d1d1d] px-3.5 py-2 transition-colors hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-teal-400/60"
                >
                    <span
                        className={cn(
                            "flex size-8 shrink-0 items-center justify-center rounded-md",
                            accentClass,
                        )}
                    >
                        <Icon className="size-4" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col font-mono">
                        <span className="truncate text-xs font-semibold text-teal-400 uppercase">
                            {t(titleKey)}
                        </span>
                        <span className="truncate text-lg/6 font-bold text-stone-200">
                            {summaries ? (
                                formatBytes(getTotalBytes(summaries[range].traffic))
                            ) : (
                                <Skeleton className="my-1 h-4 w-20" />
                            )}
                        </span>
                        {summaries && <TrafficSplit traffic={summaries[range].traffic} />}
                    </span>
                    <ChevronRight
                        className="size-4 shrink-0 text-zinc-500 transition-colors group-hover:text-zinc-200 rtl:rotate-180"
                        aria-hidden="true"
                    />
                </Link>
            ))}
        </div>
    );
}
