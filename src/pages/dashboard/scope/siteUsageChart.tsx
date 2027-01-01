import type { DateKey } from "@app-types/types";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@components/ui/chart";
import type { SiteDailyUsageEntry } from "@shared/domain/usageAggregation";

import "@styles/chart.css";
import { parseDateKey } from "@shared/utils/dateUtils";
import { formatBytes, formatDate } from "@shared/utils/format";
import { Bar, BarChart, Rectangle, XAxis, type BarShapeProps } from "recharts";

import { getLanguage } from "@/i18n/language";

const CHART_CONFIG = { bytes: { color: "var(--dash-accent)" } } satisfies ChartConfig;

const MAX_DAYS_WITH_EVERY_LABEL = 14;
const LABEL_INTERVAL_DAYS = 7;

function getLabeledDays(days: readonly SiteDailyUsageEntry[]): DateKey[] {
    const interval = days.length > MAX_DAYS_WITH_EVERY_LABEL ? LABEL_INTERVAL_DAYS : 1;
    return days
        .filter((_, index) => (days.length - 1 - index) % interval === 0)
        .map(({ day }) => day);
}

function formatDayLabel(day: DateKey): string {
    return parseDateKey(day).toLocaleDateString(getLanguage(), { month: "short", day: "numeric" });
}

function DayTooltip({
    active,
    payload,
}: {
    active?: boolean;
    payload?: Array<{ payload: SiteDailyUsageEntry }>;
}) {
    const entry = payload?.[0]?.payload;
    if (!active || !entry) return null;

    return (
        <div className="border-dash-border-strong bg-dash-bg rounded-lg border px-3 py-2 text-xs shadow-xl">
            <div className="text-zinc-400">{formatDate(entry.day)}</div>
            <div className="font-mono font-medium text-zinc-100">{formatBytes(entry.bytes)}</div>
        </div>
    );
}

function DayBar({ isSelected, ...props }: BarShapeProps & { isSelected?: boolean }) {
    return <Rectangle {...props} fillOpacity={isSelected ? 1 : 0.6} />;
}

export default function SiteUsageChart({
    days,
    selectedDay,
    onSelectDay,
}: {
    days: readonly SiteDailyUsageEntry[];
    selectedDay: DateKey | undefined;
    onSelectDay: (day: DateKey) => void;
}) {
    return (
        <ChartContainer config={CHART_CONFIG} dir="ltr" className="aspect-auto h-52 w-full pb-2">
            <BarChart
                accessibilityLayer
                data={days.map((entry) => ({ ...entry, isSelected: entry.day === selectedDay }))}
                margin={{ top: 8, left: 16, right: 16 }}
                barCategoryGap="15%"
            >
                <XAxis
                    dataKey="day"
                    ticks={getLabeledDays(days)}
                    interval="preserveEnd"
                    minTickGap={8}
                    tickLine={false}
                    axisLine={false}
                    tickMargin={8}
                    tick={{ fill: "var(--color-zinc-400)" }}
                    tickFormatter={formatDayLabel}
                />
                <ChartTooltip
                    content={<DayTooltip />}
                    cursor={{ stroke: "none", fillOpacity: 0.4 }}
                />
                <Bar
                    dataKey="bytes"
                    fill="var(--color-bytes)"
                    radius={[4, 4, 0, 0]}
                    maxBarSize={96}
                    // Usage updates every few seconds while browsing, which would replay the animation.
                    isAnimationActive={false}
                    shape={DayBar}
                    // Makes the whole column clickable, as a bar can be too short to hit.
                    background={{ fill: "transparent", cursor: "pointer" }}
                    cursor="pointer"
                    onClick={(_, index) => {
                        const entry = days[index];
                        if (entry) onSelectDay(entry.day);
                    }}
                />
            </BarChart>
        </ChartContainer>
    );
}
