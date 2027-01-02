import { type DashboardTableFeatures, useDashboardTable } from "@hooks/useDashboardTable";
import DataTable from "@pages/dashboard/shared/dataTable";
import { TABLE_PANEL_CLASS } from "@pages/dashboard/shared/tableStyles";
import {
    createUsageColumns,
    type UsageShareRow,
    withShare,
} from "@pages/dashboard/shared/usageColumns";
import type { SiteDailyUsageEntry, SiteDailyUsageReport } from "@shared/domain/usageAggregation";
import { buildDatePath } from "@shared/extension/routes";
import { parseDateKey } from "@shared/utils/dateUtils";
import { createColumnHelper } from "@tanstack/react-table";
import { useRef } from "react";
import { Link } from "react-router";

import { getLanguage } from "@/i18n/language";
import { t } from "@/i18n/t";

type DayRow = SiteDailyUsageEntry & UsageShareRow;

const helper = createColumnHelper<DashboardTableFeatures, DayRow>();

const COLUMNS = helper.columns([
    helper.accessor("day", {
        header: () => t("common_date"),
        cell: ({ row }) => <DayCell day={row.original.day} />,
    }),
    ...createUsageColumns<DayRow>(),
]);

export default function DailyUsageTable({
    report: { days, totalBytes, uploadedBytes },
}: {
    report: SiteDailyUsageReport;
}) {
    const containerRef = useRef<HTMLDivElement>(null);
    const table = useDashboardTable({
        data: withShare(days, totalBytes),
        columns: COLUMNS,
        getRowId: (row) => row.day,
    });

    return (
        <section>
            <div ref={containerRef} className={TABLE_PANEL_CLASS}>
                <DataTable
                    table={table}
                    totalBytes={totalBytes}
                    uploadedBytes={uploadedBytes}
                    scrollTargetRef={containerRef}
                />
            </div>
        </section>
    );
}

function DayCell({ day }: { day: DayRow["day"] }) {
    return (
        <div className="flex items-baseline gap-2">
            <Link
                to={buildDatePath(day)}
                className="hover:text-dash-accent font-mono text-zinc-100 hover:underline"
            >
                {day}
            </Link>
            <span className="text-xs text-zinc-500">
                {parseDateKey(day).toLocaleDateString(getLanguage(), { weekday: "short" })}
            </span>
        </div>
    );
}
