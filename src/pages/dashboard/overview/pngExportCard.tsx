import type { PngExportReport } from "@shared/domain/usageAggregation";
import { parseDateKey } from "@shared/utils/dateUtils";
import { formatBytes, formatDate } from "@shared/utils/format";
import { useId } from "react";
import {
    Bar,
    BarChart,
    CartesianGrid,
    LabelList,
    XAxis,
    YAxis,
    type LabelProps,
    type XAxisTickContentProps,
} from "recharts";

import { getLanguage } from "@/i18n/language";
import { t } from "@/i18n/t";

/** CSS size of the card; the PNG is rendered at `PNG_EXPORT_SCALE` times this (1920×1080). */
export const PNG_EXPORT_WIDTH = 960;
export const PNG_EXPORT_HEIGHT = 540;
export const PNG_EXPORT_SCALE = 2;

// Fixed chart size (the panel's content box) so the chart is fully drawn on first paint.
const CHART_WIDTH = 870;
const CHART_HEIGHT = 280;

/**
 * The line under a day's number: "Today" on the last day, the month's name on the first day and on
 * each 1st. A caption is wider than one bar slot, so of two neighbours only the later one is kept.
 */
function dayCaption(days: PngExportReport["days"], index: number): string | undefined {
    const lastIndex = days.length - 1;
    if (index === lastIndex) return t("dashboard_today");

    const startsMonth = (i: number) => days[i]!.date.endsWith("-01");
    if (index !== 0 && !startsMonth(index)) return undefined;
    if (index + 1 === lastIndex || startsMonth(index + 1)) return undefined;
    return parseDateKey(days[index]!.date).toLocaleDateString(getLanguage(), {
        month: "short",
    });
}

function DayTick({
    x,
    y,
    index,
    days,
}: Partial<XAxisTickContentProps> & { days: PngExportReport["days"] }) {
    // Recharts injects the tick's props when it clones the element passed to `XAxis`.
    if (index === undefined) return null;
    return (
        <text x={x} y={y} textAnchor="middle" className="fill-neutral-400">
            <tspan x={x} dy="0.71em">
                {parseDateKey(days[index]!.date).toLocaleDateString(getLanguage(), {
                    day: "numeric",
                })}
            </tspan>
            <tspan x={x} dy="1.4em">
                {dayCaption(days, index)}
            </tspan>
        </text>
    );
}

function Stat({ label, value, detail }: { label: string; value: string; detail?: string }) {
    const labelId = useId();
    return (
        <figure
            aria-labelledby={labelId}
            className="flex flex-col gap-2 rounded-lg border border-white/8 bg-[#1d1d1d] px-5 py-4"
        >
            <figcaption
                id={labelId}
                className="font-mono text-sm font-semibold text-teal-400 uppercase"
            >
                {label}
            </figcaption>
            <span className="flex items-baseline justify-between gap-3">
                <span dir="ltr" className="font-mono text-2xl font-bold text-stone-200">
                    {value}
                </span>
                {detail && <span className="text-sm text-neutral-400">{detail}</span>}
            </span>
        </figure>
    );
}

function BusiestDayLabel({
    index,
    x,
    y,
    width,
    busiestIndex,
    text,
}: LabelProps & { busiestIndex: number; text: string }) {
    if (index !== busiestIndex) return null;
    return (
        <text
            x={Number(x) + Number(width) / 2}
            y={Number(y) - 8}
            textAnchor="middle"
            // The outline hides the grid line behind the label.
            className="fill-stone-200 stroke-[#1d1d1d] stroke-6 font-mono text-xs font-semibold [paint-order:stroke]"
        >
            {text}
        </text>
    );
}

export function PngExportCard({
    report,
    ref,
}: {
    report: PngExportReport;
    ref?: React.Ref<HTMLDivElement>;
}) {
    const { days, totalBytes, dailyAverageBytes, busiestDay } = report;
    const todayKey = days.at(-1)!.date;

    return (
        <div
            ref={ref}
            dir={getLanguage() === "ar" ? "rtl" : "ltr"}
            style={{ width: PNG_EXPORT_WIDTH, height: PNG_EXPORT_HEIGHT }}
            className="flex flex-col justify-between bg-[#111112] p-8 font-sans text-stone-200"
        >
            <header className="flex items-baseline justify-between gap-4">
                <div className="text-2xl font-bold text-stone-100">
                    TubeSize <span className="text-neutral-500">·</span> {t("dashboard_month")}
                </div>
                <span className="text-base text-neutral-400">
                    {formatDate([days[0]!.date, todayKey])}
                </span>
            </header>

            <div className="grid grid-cols-3 gap-3">
                <Stat label={t("common_total")} value={formatBytes(totalBytes)} />
                <Stat
                    label={t("dashboard_exportPngDailyAverage")}
                    value={formatBytes(dailyAverageBytes)}
                />
                <Stat
                    label={t("dashboard_busiestDay")}
                    value={formatBytes(busiestDay.bytes)}
                    detail={formatDate(busiestDay.date)}
                />
            </div>

            <div
                dir="ltr"
                className="[&_.recharts-cartesian-axis-tick_text]:fill-muted-foreground [&_.recharts-cartesian-grid_line]:stroke-border/50 rounded-lg border border-white/8 bg-[#1d1d1d] p-3 text-xs"
            >
                <BarChart
                    width={CHART_WIDTH}
                    height={CHART_HEIGHT}
                    data={days}
                    margin={{ top: 22, right: 24, left: 4, bottom: 0 }}
                    barCategoryGap="20%"
                >
                    <CartesianGrid vertical={false} />
                    <XAxis
                        dataKey="date"
                        interval={0}
                        height={44}
                        tickLine={false}
                        axisLine={false}
                        tickMargin={8}
                        tick={<DayTick days={days} />}
                    />
                    <YAxis
                        tickLine={false}
                        axisLine={false}
                        width={64}
                        tickFormatter={(value: number) => formatBytes(value)}
                    />
                    <Bar
                        dataKey="bytes"
                        fill="var(--color-teal-400)"
                        radius={[4, 4, 0, 0]}
                        isAnimationActive={false}
                    >
                        <LabelList
                            dataKey="bytes"
                            content={
                                <BusiestDayLabel
                                    busiestIndex={days.findIndex(
                                        (day) => day.date === busiestDay.date,
                                    )}
                                    text={formatBytes(busiestDay.bytes)}
                                />
                            }
                        />
                    </Bar>
                </BarChart>
            </div>
        </div>
    );
}
