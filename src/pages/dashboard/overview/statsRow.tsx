import type { UsageRange } from "@app-types/types";
import { useCurrentDateKey } from "@hooks/useLiveDbQuery";
import { type RangeUsageSummary, summarizeRangeUsage } from "@shared/domain/usageAggregation";
import { buildRangePath } from "@shared/extension/routes";
import { formatBytes } from "@shared/utils/format";
import { cn } from "@shared/utils/utils";
import {
    Activity,
    CalendarDays,
    CalendarRange,
    Database,
    Minus,
    TrendingDown,
    TrendingUp,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Link } from "react-router";

import type { SiteUsage } from "@/db";
import { type MessageKey, t } from "@/i18n/t";

const RANGE_TITLE_KEYS: Record<UsageRange, MessageKey> = {
    today: "dashboard_today",
    week: "dashboard_week",
    month: "dashboard_month",
    lifetime: "dashboard_lifetime",
};

const TREND_LABEL_KEYS: Partial<Record<UsageRange, MessageKey>> = {
    today: "dashboard_trendVsYesterday",
    week: "dashboard_trendVsPreviousWeek",
    month: "dashboard_trendVsPreviousMonth",
};

function TrendBadge({ range, trendPercent }: { range: UsageRange; trendPercent: number }) {
    const formatted = trendPercent > 0 ? `+${trendPercent}%` : `${trendPercent}%`;
    const labelKey = TREND_LABEL_KEYS[range];
    const description = labelKey ? t(labelKey, [formatted]) : formatted;

    let Icon = Minus;
    let toneClass = "border-neutral-700 bg-neutral-800/80 text-neutral-400";
    if (trendPercent > 0) {
        Icon = TrendingUp;
        toneClass = "border-amber-500/20 bg-amber-500/10 text-amber-400";
    } else if (trendPercent < 0) {
        Icon = TrendingDown;
        toneClass = "border-emerald-500/20 bg-emerald-500/10 text-emerald-400";
    }

    return (
        <span
            dir="ltr"
            title={description}
            aria-label={description}
            className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 font-mono text-[11px] font-semibold",
                toneClass,
            )}
        >
            <Icon className="size-3" aria-hidden="true" />
            {formatted}
        </span>
    );
}

function StatsCard({
    range,
    summary,
    icon: Icon,
    accentClass,
}: {
    range: UsageRange;
    summary: RangeUsageSummary;
    icon: LucideIcon;
    accentClass: string;
}) {
    return (
        <div className="flex h-full flex-col justify-between gap-2.5 rounded-lg border border-white/8 bg-[#1d1d1d] py-4 ps-5 pe-3.5 transition-colors hover:cursor-pointer hover:bg-neutral-800">
            <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2 font-mono text-sm font-semibold text-teal-400 uppercase">
                    <span
                        className={cn(
                            "flex size-6 shrink-0 items-center justify-center rounded-md",
                            accentClass,
                        )}
                    >
                        <Icon className="size-3.5" />
                    </span>
                    <span className="truncate">{t(RANGE_TITLE_KEYS[range])}</span>
                </div>
                {summary.trendPercent !== undefined && (
                    <TrendBadge range={range} trendPercent={summary.trendPercent} />
                )}
            </div>

            <div className="font-mono text-2xl font-bold text-stone-200">
                {formatBytes(summary.totalBytes)}
            </div>

            <div className="flex items-center justify-between gap-2 font-mono text-xs">
                {summary.dailyAverageBytes !== undefined && (
                    <span className="truncate text-neutral-400">
                        {t("dashboard_dailyAverage", [formatBytes(summary.dailyAverageBytes)])}
                    </span>
                )}
                <span className="ms-auto shrink-0 text-teal-600 underline">
                    {t("dashboard_viewDetails")}
                </span>
            </div>
        </div>
    );
}

export function StatsRow({ usage }: { usage: SiteUsage[] }) {
    const today = useCurrentDateKey();
    const summaries = summarizeRangeUsage(usage, today);

    const cards: Array<{
        to: string;
        range: UsageRange;
        summary: RangeUsageSummary;
        icon: LucideIcon;
        accentClass: string;
    }> = [
        {
            to: buildRangePath("today"),
            range: "today",
            summary: summaries.today,
            icon: CalendarDays,
            accentClass: "bg-sky-500/10 text-sky-400",
        },
        {
            to: buildRangePath("week"),
            range: "week",
            summary: summaries.week,
            icon: CalendarRange,
            accentClass: "bg-emerald-500/10 text-emerald-400",
        },
        {
            to: buildRangePath("month"),
            range: "month",
            summary: summaries.month,
            icon: Activity,
            accentClass: "bg-violet-500/10 text-violet-400",
        },
        {
            to: buildRangePath("lifetime"),
            range: "lifetime",
            summary: summaries.lifetime,
            icon: Database,
            accentClass: "bg-amber-500/10 text-amber-400",
        },
    ];

    return (
        <div className="grid grid-cols-1 gap-2 py-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {cards.map((card) => (
                <Link to={card.to} key={card.range} className="block">
                    <StatsCard {...card} />
                </Link>
            ))}
        </div>
    );
}
