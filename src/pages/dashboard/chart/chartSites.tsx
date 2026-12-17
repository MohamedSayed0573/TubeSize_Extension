import type { SiteKey } from "@app-types/types";
import { getSiteKey } from "@shared/domain/domain";
import { aggregateSitesUsage } from "@shared/domain/usageAggregation";
import { buildSitePath } from "@shared/extension/routes";
import CONFIG from "@shared/utils/constants";
import { formatBytes } from "@shared/utils/format";
import { useNavigate } from "react-router";
import { Bar, BarChart, CartesianGrid, LabelList, XAxis, YAxis } from "recharts";

import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import type { SiteUsage } from "@/db";

const chartConfig = {
    sites: {
        label: "Sites",
        color: "var(--chart-1)",
    },
} satisfies ChartConfig;

const MAX_SITES = 10;
const MAX_LABEL_CHARS = 20;

function truncateLabel(label: string): string {
    return label.length > MAX_LABEL_CHARS ? `${label.slice(0, MAX_LABEL_CHARS - 1)}…` : label;
}

type ChartSiteItem = {
    site: SiteKey;
    label: string;
    bytes: number;
};
type TooltipPayloadEntry = { payload: ChartSiteItem };

function buildSiteData(usage: SiteUsage[]): ChartSiteItem[] {
    return aggregateSitesUsage(usage)
        .filter((item) => item.bytes >= CONFIG.MIN_CHARTED_SITE_BYTES)
        .slice(0, MAX_SITES)
        .map((item) => ({
            site: item.site,
            label: item.site,
            bytes: item.bytes,
        }));
}

function ChartSitesTooltipContent({
    active,
    payload,
}: {
    active?: boolean;
    payload?: TooltipPayloadEntry[];
}) {
    const data = payload?.[0]?.payload;
    if (!active || !data) return null;

    return (
        <div className="border-dash-border-strong bg-dash-bg/95 min-w-40 rounded-lg border px-3 py-2 text-xs shadow-xl backdrop-blur">
            <div className="flex items-center justify-between gap-6">
                <span className="max-w-48 truncate text-zinc-300">{data.label}</span>
                <span className="text-dash-accent font-mono font-semibold tabular-nums">
                    {formatBytes(data.bytes)}
                </span>
            </div>
        </div>
    );
}

export default function ChartSites({ usage }: { usage: SiteUsage[] }) {
    const navigate = useNavigate();

    const chartData = buildSiteData(usage);

    return (
        <div className="flex flex-col pt-4">
            <ChartContainer
                config={chartConfig}
                dir="ltr"
                className="aspect-auto h-[clamp(18rem,calc(100vh-26rem),34rem)] w-full"
            >
                <BarChart
                    accessibilityLayer
                    data={chartData}
                    layout="vertical"
                    margin={{
                        left: 0,
                        right: 80,
                    }}
                >
                    <CartesianGrid horizontal={false} strokeDasharray="3 3" />
                    <XAxis dataKey="bytes" type="number" axisLine={false} hide />
                    <YAxis
                        dataKey="label"
                        type="category"
                        tickLine={false}
                        tickMargin={10}
                        axisLine={false}
                        width={160}
                        tickFormatter={(value: string) => truncateLabel(value)}
                    />
                    <ChartTooltip
                        cursor={{ fill: "var(--dash-border)", stroke: "none" }}
                        content={<ChartSitesTooltipContent />}
                    />
                    <Bar
                        dataKey="bytes"
                        fill="var(--color-sites)"
                        activeBar={{ fillOpacity: 0.8 }}
                        radius={[0, 4, 4, 0]}
                        maxBarSize={24}
                        cursor="pointer"
                        onClick={(data) => {
                            const payload: unknown = data.payload;
                            if (
                                typeof payload === "object" &&
                                payload !== null &&
                                "site" in payload &&
                                typeof payload.site === "string"
                            ) {
                                void navigate(buildSitePath(getSiteKey(payload.site)));
                            }
                        }}
                    >
                        <LabelList
                            dataKey="bytes"
                            position="right"
                            offset={8}
                            cursor="pointer"
                            className="fill-zinc-200 font-mono"
                            fontSize={12}
                            formatter={(value) => formatBytes(Number(value))}
                        />
                    </Bar>
                </BarChart>
            </ChartContainer>
        </div>
    );
}
