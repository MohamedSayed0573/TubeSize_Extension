import SiteIcon from "@components/siteIcon";
import {
    Table,
    TableBody,
    TableCell,
    TableFooter,
    TableHead,
    TableHeader,
    TableRow,
} from "@components/ui/table";
import { usePagination } from "@hooks/usePagination";
import { useTableQuery } from "@hooks/useTableQuery";
import NoUsageData from "@pages/dashboard/shared/noUsageData";
import TablePagination from "@pages/dashboard/shared/tablePagination";
import TableToolbar, { NoSearchResults } from "@pages/dashboard/shared/tableToolbar";
import type { SiteUsageTotal } from "@shared/domain/domain";
import { aggregateSitesUsage } from "@shared/domain/usageAggregation";
import { SITE_TABLE_QUERY, type SiteSortKey } from "@shared/domain/usageTableQuery";
import { isFirefox } from "@shared/extension/browser";
import { formatBytes } from "@shared/utils/format";
import { Globe } from "lucide-react";
import { useRef, type ReactNode } from "react";

import type { SiteUsage } from "@/db";
import { t, type MessageKey } from "@/i18n/t";

const SORT_LABELS: Record<SiteSortKey, MessageKey> = {
    largest: "dashboard_sort_largest",
    smallest: "dashboard_sort_smallest",
    name: "dashboard_sort_name",
};

export default function AllSitesTable({
    usage,
    filters,
    pageResetKey = "",
}: {
    usage: SiteUsage[];
    /** Extra toolbar controls, e.g. the date range select. */
    filters?: ReactNode;
    /** Returns to page 1 when this changes (e.g. the selected scope). */
    pageResetKey?: string;
}) {
    const containerRef = useRef<HTMLDivElement>(null);
    const allRows = aggregateSitesUsage(usage);
    const totalUsage = allRows.reduce((total, { bytes }) => total + bytes, 0);
    const table = useTableQuery(allRows, SITE_TABLE_QUERY);
    const shownUsage = table.rows.reduce((total, { bytes }) => total + bytes, 0);
    const pagination = usePagination(table.rows, {
        resetKey: `${pageResetKey}\0${table.query}\0${table.sort}`,
    });

    return (
        <section className="flex-1 p-4">
            <div
                ref={containerRef}
                className="mx-auto flex max-w-4xl flex-col overflow-hidden rounded-2xl border border-neutral-800 bg-neutral-900"
            >
                <TableToolbar
                    query={table.query}
                    onQueryChange={table.setQuery}
                    placeholder={t("dashboard_search_sites")}
                    sort={table.sort}
                    sortLabels={SORT_LABELS}
                    onSortChange={table.setSort}
                >
                    {filters}
                </TableToolbar>
                {allRows.length === 0 && <NoUsageData />}
                {allRows.length > 0 && table.rows.length === 0 && (
                    <NoSearchResults query={table.query} />
                )}
                {table.rows.length > 0 && (
                    <Table className="font-mono text-sm">
                        <TableHeader className="bg-neutral-800/60 text-xs tracking-wider text-neutral-400 uppercase">
                            <TableRow className="border-neutral-800 hover:bg-transparent">
                                <TableHead className="text-center">#</TableHead>
                                <TableHead>{t("common_website")}</TableHead>
                                <TableHead className="w-10/100">{t("common_share")}</TableHead>
                                <TableHead className="w-20/100">{t("common_dataUsed")}</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {pagination.pageItems.map((row, index) => {
                                const share = totalUsage ? (row.bytes / totalUsage) * 100 : 0;
                                return (
                                    <SiteRow
                                        key={row.site}
                                        index={pagination.startIndex + index}
                                        row={row}
                                        share={share}
                                    />
                                );
                            })}
                        </TableBody>
                        <TableFooter className="border-neutral-800 bg-neutral-800/40">
                            <TableRow className="border-0 hover:bg-transparent">
                                <TableHead
                                    colSpan={2}
                                    className="text-center text-sm text-stone-200"
                                >
                                    {t("common_total")}
                                </TableHead>
                                <TableCell className="text-center text-stone-100" colSpan={2}>
                                    {formatBytes(shownUsage)}
                                </TableCell>
                            </TableRow>
                        </TableFooter>
                    </Table>
                )}

                {pagination.shouldPaginate && (
                    <TablePagination
                        page={pagination.page}
                        totalPages={pagination.totalPages}
                        pageSize={pagination.pageSize}
                        pageSizeOptions={pagination.pageSizeOptions}
                        totalItems={pagination.totalItems}
                        startIndex={pagination.startIndex}
                        endIndex={pagination.endIndex}
                        onPageChange={pagination.setPage}
                        onPageSizeChange={pagination.setPageSize}
                        scrollTargetRef={containerRef}
                    />
                )}
            </div>
        </section>
    );
}

function SiteRow({ index, row, share }: { index: number; row: SiteUsageTotal; share: number }) {
    return (
        <TableRow className="border-neutral-800/80 transition-colors hover:bg-neutral-800/50">
            <TableCell className="text-center text-neutral-500">{index + 1}</TableCell>
            <TableCell>
                <div className="flex items-center gap-2.5">
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-md border border-neutral-700 bg-neutral-950 p-1">
                        {isFirefox() ? (
                            // Placeholder: no icon endpoint on Firefox, and
                            // fetching here would contact closed-tab sites.
                            <Globe className="size-full rounded-sm" />
                        ) : (
                            <SiteIcon
                                origin={row.origin}
                                className="size-full rounded-sm"
                                alt={t("common_website")}
                            />
                        )}
                    </span>
                    <span className="block truncate text-stone-200">{row.site}</span>
                </div>
            </TableCell>
            <TableCell className="">{share.toFixed(1)}%</TableCell>
            <TableCell className="font-medium whitespace-nowrap text-stone-200">
                {formatBytes(row.bytes)}
            </TableCell>
        </TableRow>
    );
}
