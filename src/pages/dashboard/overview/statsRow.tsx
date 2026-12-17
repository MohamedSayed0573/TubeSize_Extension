import type { UsageRange } from "@app-types/types";
import { summarizeRangeUsage } from "@shared/domain/usageAggregation";
import { buildRangePath } from "@shared/extension/routes";
import { formatBytes } from "@shared/utils/format";
import type { LucideIcon } from "lucide-react";
import { Link } from "react-router";

import type { SiteUsage } from "@/db";
import { t } from "@/i18n/t";

import { STAT_CARD_CLASS, STAT_CARDS } from "./statCards";

export function StatLabel({ range, icon: Icon }: { range: UsageRange; icon: LucideIcon }) {
    return (
        <div className="flex items-center gap-2 text-xs font-medium tracking-wide text-zinc-400 uppercase">
            <span className="bg-dash-accent-muted text-dash-accent flex size-6 items-center justify-center rounded-md">
                <Icon className="size-3.5" aria-hidden="true" />
            </span>
            {t(`dashboard_${range}`)}
        </div>
    );
}

export function StatsRow({ usage }: { usage: SiteUsage[] }) {
    const totals = summarizeRangeUsage(usage);

    return (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {STAT_CARDS.map(({ range, icon }) => (
                <Link to={buildRangePath(range)} key={range} className={STAT_CARD_CLASS}>
                    <StatLabel range={range} icon={icon} />
                    <span className="font-mono text-2xl font-semibold text-zinc-50 tabular-nums">
                        {formatBytes(totals[range])}
                    </span>
                    <span className="group-hover:text-dash-accent text-xs text-zinc-400 transition-colors">
                        {t("dashboard_viewDetails")}
                    </span>
                </Link>
            ))}
        </div>
    );
}
