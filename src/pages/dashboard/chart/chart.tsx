import type { DateKey } from "@app-types/types";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@components/ui/chart";
import { summarizeDailyUsage, type DailySiteUsage } from "@shared/domain/usageAggregation";

import "@styles/chart.css";
import { buildDatePath } from "@shared/extension/routes";
import { parseDateKey, toDateKey } from "@shared/utils/dateUtils";
import { formatBytes } from "@shared/utils/format";
import { useNavigate } from "react-router";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";

import type { SiteUsage } from "@/db";
import { getLanguage } from "@/i18n/language";
import { t } from "@/i18n/t";

const chartConfig = {
    usage: {
        label: "Usage",
        color: "var(--chart-1)",
    },
} satisfies ChartConfig;

type TooltipPayloadEntry = { payload: DailySiteUsage };

const MAX_VISIBLE_SITES = 3;

function ChartTooltipContentCustom({
    active,
    payload,
}: {
    active?: boolean;
    payload?: TooltipPayloadEntry[];
}) {
    const data = payload?.[0]?.payload;
    if (!active || !data) return null;

    const visibleEntries = data.sites.slice(0, MAX_VISIBLE_SITES);
    const hiddenCount = data.sites.length - visibleEntries.length;

    return (
        <div className="border-dash-border-strong bg-dash-bg/95 min-w-56 rounded-lg border px-3 py-2.5 text-xs shadow-xl backdrop-blur">
            <div className="mb-2 flex items-baseline justify-between gap-4">
                <span className="font-medium text-zinc-100">
                    {parseDateKey(data.date).toLocaleDateString(getLanguage(), {
                        weekday: "short",
                        month: "short",
                        day: "numeric",
                    })}
                </span>
                <span className="text-dash-accent font-mono font-semibold tabular-nums">
                    {formatBytes(data.usage)}
                </span>
            </div>

            <div className="border-dash-border grid gap-1 border-t pt-2">
                {visibleEntries.map((site) => (
                    <div key={site.site} className="flex items-center justify-between gap-4">
                        <span className="max-w-40 truncate text-zinc-400">{site.site}</span>
                        <span className="font-mono text-zinc-200 tabular-nums">
                            {formatBytes(site.bytes)}
                        </span>
                    </div>
                ))}

                {hiddenCount > 0 && (
                    <span className="text-zinc-500">{t("dashboard_moreSites", [hiddenCount])}</span>
                )}
            </div>
        </div>
    );
}

export function Chart({ usage }: { usage: SiteUsage[] }) {
    const navigate = useNavigate();
    const usageData = summarizeDailyUsage(usage);

    return (
        <div className="flex flex-col pt-4">
            <ChartContainer
                config={chartConfig}
                dir="ltr"
                className="aspect-auto h-[clamp(18rem,calc(100vh-26rem),34rem)] w-full"
            >
                <BarChart
                    accessibilityLayer
                    data={usageData}
                    margin={{
                        left: 0,
                        right: 0,
                        top: 8,
                    }}
                >
                    <CartesianGrid vertical={false} strokeDasharray="3 3" />
                    <XAxis
                        dataKey="date"
                        tickLine={false}
                        axisLine={false}
                        tickMargin={8}
                        minTickGap={32}
                        tickFormatter={(value: DateKey) => {
                            const d = parseDateKey(value);
                            return d.toLocaleDateString(getLanguage(), {
                                month: "short",
                                day: "numeric",
                            });
                        }}
                    />
                    <YAxis
                        tickLine={false}
                        axisLine={false}
                        width={64}
                        tickFormatter={(value: number) => formatBytes(value)}
                    />
                    <ChartTooltip
                        cursor={{ fill: "var(--dash-border)", stroke: "none" }}
                        content={<ChartTooltipContentCustom />}
                    />
                    <Bar
                        dataKey="usage"
                        fill="var(--color-usage)"
                        cursor="pointer"
                        radius={[4, 4, 0, 0]}
                        maxBarSize={36}
                        activeBar={{ fillOpacity: 0.8 }}
                        onClick={(data) => {
                            const payload: unknown = data.payload;
                            if (
                                typeof payload === "object" &&
                                payload !== null &&
                                "date" in payload &&
                                typeof payload.date === "string"
                            ) {
                                const date = toDateKey(payload.date);
                                if (date) void navigate(buildDatePath(date));
                            }
                        }}
                    />
                </BarChart>
            </ChartContainer>
        </div>
    );
}
