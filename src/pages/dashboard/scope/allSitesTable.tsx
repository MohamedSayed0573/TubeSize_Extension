import SiteIcon from "@components/siteIcon";
import {
    compareText,
    type DashboardTableFeatures,
    useDashboardTable,
} from "@hooks/useDashboardTable";
import { useTableQuery } from "@hooks/useTableQuery";
import DataTable from "@pages/dashboard/shared/dataTable";
import NoUsageData from "@pages/dashboard/shared/noUsageData";
import { TABLE_PANEL_CLASS } from "@pages/dashboard/shared/tableStyles";
import TableToolbar, { NoSearchResults } from "@pages/dashboard/shared/tableToolbar";
import {
    createUsageColumns,
    type UsageShareRow,
    withShare,
} from "@pages/dashboard/shared/usageColumns";
import { getSiteLabel, type SiteUsageTotal } from "@shared/domain/domain";
import { aggregateSitesUsage } from "@shared/domain/usageAggregation";
import { isFirefox } from "@shared/extension/browser";
import { buildSitePath } from "@shared/extension/routes";
import { createColumnHelper, type SortingState } from "@tanstack/react-table";
import { Globe } from "lucide-react";
import { useRef } from "react";
import { Link } from "react-router";

import type { SiteUsage } from "@/db";
import { t, type MessageKey } from "@/i18n/t";

type SiteRow = SiteUsageTotal & UsageShareRow;
type SiteSortKey = "largest" | "smallest" | "name";

const SORTS: Record<SiteSortKey, SortingState> = {
    largest: [{ id: "bytes", desc: true }],
    smallest: [{ id: "bytes", desc: false }],
    name: [{ id: "site", desc: false }],
};

const SORT_LABELS: Record<SiteSortKey, MessageKey> = {
    largest: "dashboard_sort_largest",
    smallest: "dashboard_sort_smallest",
    name: "dashboard_sort_name",
};

const helper = createColumnHelper<DashboardTableFeatures, SiteRow>();

const COLUMNS = helper.columns([
    helper.accessor("site", {
        header: () => t("common_website"),
        cell: ({ row }) => <SiteCell row={row.original} />,
        sortFn: compareText,
    }),
    ...createUsageColumns<SiteRow>(),
]);

export default function AllSitesTable({
    usage,
    pageResetKey,
}: {
    usage: SiteUsage[];
    pageResetKey?: string;
}) {
    const containerRef = useRef<HTMLDivElement>(null);
    const allSites = aggregateSitesUsage(usage);
    const totalUsage = allSites.reduce((total, { bytes }) => total + bytes, 0);
    const { query, sort, sorting, setQuery, setSort } = useTableQuery(SORTS, "largest");
    const table = useDashboardTable({
        data: withShare(allSites, totalUsage),
        columns: COLUMNS,
        getRowId: (row) => row.site,
        getSearchText: (row) => `${row.site}\n${getSiteLabel(row.site)}`,
        query,
        sorting,
        pageResetKey,
    });
    const shownSites = table.getFilteredRowModel().rows;
    const shownUsage = shownSites.reduce((total, { original }) => total + original.bytes, 0);

    return (
        <section>
            <div ref={containerRef} className={TABLE_PANEL_CLASS}>
                <TableToolbar
                    query={query}
                    onQueryChange={setQuery}
                    placeholder={t("dashboard_search_sites")}
                    sort={sort}
                    sortLabels={SORT_LABELS}
                    onSortChange={setSort}
                />
                {allSites.length === 0 && <NoUsageData className="border-0" />}
                {allSites.length > 0 && shownSites.length === 0 && (
                    <NoSearchResults query={query} />
                )}
                {shownSites.length > 0 && (
                    <DataTable
                        table={table}
                        totalBytes={shownUsage}
                        scrollTargetRef={containerRef}
                    />
                )}
            </div>
        </section>
    );
}

function SiteCell({ row }: { row: SiteUsageTotal }) {
    return (
        <div className="flex min-w-0 items-center gap-2.5">
            <span className="bg-dash-bg ring-dash-border flex size-6 shrink-0 items-center justify-center rounded-md p-1 ring-1">
                {isFirefox() ? (
                    // Placeholder: no icon endpoint on Firefox, and
                    // fetching here would contact closed-tab sites.
                    <Globe className="size-full rounded-sm text-zinc-400" />
                ) : (
                    <SiteIcon
                        origin={row.origin}
                        className="size-full rounded-sm"
                        alt={t("common_website")}
                    />
                )}
            </span>
            <Link
                to={buildSitePath(row.site)}
                className="hover:text-dash-accent truncate text-zinc-100 hover:underline"
            >
                {row.site}
            </Link>
        </div>
    );
}
