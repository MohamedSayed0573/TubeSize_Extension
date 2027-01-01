import type { DateKey } from "@app-types/types";
import { type DashboardTableFeatures, useDashboardTable } from "@hooks/useDashboardTable";
import { useTableQuery } from "@hooks/useTableQuery";
import DataTable from "@pages/dashboard/shared/dataTable";
import { TABLE_BYTES_CELL_CLASS, TABLE_PANEL_CLASS } from "@pages/dashboard/shared/tableStyles";
import { type UsageShareRow, withShare } from "@pages/dashboard/shared/usageColumns";
import { fillDailyUsage, type SiteDailyUsageEntry } from "@shared/domain/usageAggregation";
import { buildDatePath } from "@shared/extension/routes";
import { parseDateKey } from "@shared/utils/dateUtils";
import { formatBytes, formatDate } from "@shared/utils/format";
import { createColumnHelper, type SortingState } from "@tanstack/react-table";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Link } from "react-router";

import { getLanguage } from "@/i18n/language";
import { type MessageKey, t } from "@/i18n/t";

import SiteUsageChart from "./siteUsageChart";

type DayRow = SiteDailyUsageEntry & UsageShareRow;
type DaySortKey = "newest" | "oldest" | "largest" | "smallest";

const SORTS: Record<DaySortKey, SortingState> = {
    newest: [{ id: "day", desc: true }],
    oldest: [{ id: "day", desc: false }],
    largest: [{ id: "bytes", desc: true }],
    smallest: [{ id: "bytes", desc: false }],
};

const helper = createColumnHelper<DashboardTableFeatures, DayRow>();

const COLUMNS = helper.columns([
    helper.accessor("day", {
        header: () => <SortHeader label="common_date" descending="newest" ascending="oldest" />,
        cell: ({ row }) => <DayCell day={row.original.day} />,
        meta: { headClassName: "px-4", cellClassName: "px-4" },
    }),
    helper.accessor("share", {
        header: () => t("common_share"),
        cell: ({ row }) => `${row.original.share.toFixed(1)}%`,
        meta: {
            headClassName: "w-24 text-end",
            cellClassName: "text-end font-mono text-xs text-zinc-400 tabular-nums",
        },
    }),
    helper.accessor("bytes", {
        header: () => (
            <SortHeader label="common_dataUsed" descending="largest" ascending="smallest" />
        ),
        cell: ({ row }) => formatBytes(row.original.bytes),
        meta: { headClassName: "w-40 px-4 text-end", cellClassName: TABLE_BYTES_CELL_CLASS },
    }),
]);

export default function DailyUsageTable({
    usage,
    totalUsage,
    today,
}: {
    usage: SiteDailyUsageEntry[];
    totalUsage: number;
    today: DateKey;
}) {
    const containerRef = useRef<HTMLDivElement>(null);
    const [selectedDay, setSelectedDay] = useState<DateKey>();
    const { sorting } = useTableQuery(SORTS, "newest");
    const table = useDashboardTable({
        data: withShare(usage, totalUsage),
        columns: COLUMNS,
        getRowId: (row) => row.day,
        sorting,
    });
    const allDays = fillDailyUsage(usage, today);

    const selectDay = (day: DateKey) => {
        const rowIndex = table.getSortedRowModel().rows.findIndex(({ id }) => id === day);
        // The row may be on another table page, so it has to render before it can be scrolled to.
        flushSync(() => {
            setSelectedDay(day);
            if (rowIndex !== -1) {
                table.setPageIndex(Math.floor(rowIndex / table.state.pagination.pageSize));
            }
        });
        containerRef.current
            ?.querySelector("[aria-current]")
            ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    };

    return (
        <section className={TABLE_PANEL_CLASS}>
            <dl className="flex flex-wrap gap-x-8 gap-y-3 px-4 pt-4">
                <Stat
                    label={t("dashboard_dailyAverage")}
                    value={formatBytes(totalUsage / allDays.length)}
                />
                <Stat
                    label={t("dashboard_daysWithUsage")}
                    value={t("dashboard_daysWithUsageValue", [usage.length, allDays.length])}
                />
            </dl>
            <SiteUsageChart days={allDays} selectedDay={selectedDay} onSelectDay={selectDay} />
            <div ref={containerRef}>
                <DataTable
                    table={table}
                    showRowNumbers={false}
                    highlightedRowId={selectedDay}
                    scrollTargetRef={containerRef}
                />
            </div>
        </section>
    );
}

function Stat({ label, value }: { label: string; value: string }) {
    return (
        <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-zinc-400">{label}</dt>
            <dd className="font-mono text-base font-semibold text-zinc-100 tabular-nums">
                {value}
            </dd>
        </div>
    );
}

function SortHeader({
    label,
    descending,
    ascending,
}: {
    label: MessageKey;
    descending: DaySortKey;
    ascending: DaySortKey;
}) {
    const { sort, setSort } = useTableQuery<DaySortKey>(SORTS, "newest");
    const Arrow = sort === ascending ? ArrowUp : ArrowDown;

    return (
        <button
            type="button"
            className="focus-visible:outline-dash-accent/60 inline-flex items-center gap-1 rounded-sm tracking-wider uppercase hover:text-zinc-100 focus-visible:outline-2"
            onClick={() => setSort(sort === descending ? ascending : descending)}
        >
            {t(label)}
            {(sort === descending || sort === ascending) && (
                <Arrow className="size-3" aria-hidden="true" />
            )}
        </button>
    );
}

function DayCell({ day }: { day: DateKey }) {
    return (
        <div className="flex items-baseline gap-2 whitespace-nowrap">
            <Link
                to={buildDatePath(day)}
                className="hover:text-dash-accent text-zinc-100 hover:underline"
            >
                {formatDate(day)}
            </Link>
            <span className="text-xs text-zinc-500">
                {parseDateKey(day).toLocaleDateString(getLanguage(), { weekday: "short" })}
            </span>
        </div>
    );
}
