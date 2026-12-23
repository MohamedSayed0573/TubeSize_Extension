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
import {
    ShareBar,
    TABLE_BYTES_CELL_CLASS,
    TABLE_FOOTER_CLASS,
    TABLE_HEAD_ROW_CLASS,
    TABLE_HEADER_CLASS,
    TABLE_INDEX_CELL_CLASS,
    TABLE_PANEL_CLASS,
    TABLE_ROW_CLASS,
} from "@pages/dashboard/shared/tableStyles";
import TableToolbar, { NoSearchResults } from "@pages/dashboard/shared/tableToolbar";
import type { SiteUsageTotal } from "@shared/domain/domain";
import { aggregateSitesUsage } from "@shared/domain/usageAggregation";
import { SITE_TABLE_QUERY, type SiteSortKey } from "@shared/domain/usageTableQuery";
import { isFirefox } from "@shared/extension/browser";
import { buildSitePath } from "@shared/extension/routes";
import { formatBytes } from "@shared/utils/format";
import { Globe } from "lucide-react";
import { useRef } from "react";
import { Link } from "react-router";

import type { SiteUsage } from "@/db";
import { t, type MessageKey } from "@/i18n/t";

const SORT_LABELS: Record<SiteSortKey, MessageKey> = {
    largest: "dashboard_sort_largest",
    smallest: "dashboard_sort_smallest",
    name: "dashboard_sort_name",
};

export default function AllSitesTable({
    usage,
    pageResetKey = "",
}: {
    usage: SiteUsage[];
    pageResetKey?: string;
}) {
    const containerRef = useRef<HTMLDivElement>(null);
    const allRows = aggregateSitesUsage(usage);
    const totalUsage = allRows.reduce((total, { bytes }) => total + bytes, 0);
    const table = useTableQuery(allRows, SITE_TABLE_QUERY);
    const shownUsage = table.rows.reduce((total, { bytes }) => total + bytes, 0);
    const pagination = usePagination(table.rows, {
        pageResetKey: `${pageResetKey}\0${table.query}\0${table.sort}`,
    });

    return (
        <section>
            <div ref={containerRef} className={TABLE_PANEL_CLASS}>
                <TableToolbar
                    query={table.query}
                    onQueryChange={table.setQuery}
                    placeholder={t("dashboard_search_sites")}
                    sort={table.sort}
                    sortLabels={SORT_LABELS}
                    onSortChange={table.setSort}
                />
                {allRows.length === 0 && <NoUsageData className="border-0" />}
                {allRows.length > 0 && table.rows.length === 0 && (
                    <NoSearchResults query={table.query} />
                )}
                {table.rows.length > 0 && (
                    <Table className="text-sm">
                        <TableHeader className={TABLE_HEADER_CLASS}>
                            <TableRow className={TABLE_HEAD_ROW_CLASS}>
                                <TableHead className="w-12 text-center">#</TableHead>
                                <TableHead>{t("common_website")}</TableHead>
                                <TableHead className="w-44">{t("common_share")}</TableHead>
                                <TableHead className="w-36 px-4 text-end">
                                    {t("common_dataUsed")}
                                </TableHead>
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
                        <TableFooter className={TABLE_FOOTER_CLASS}>
                            <TableRow className="border-0 hover:bg-transparent">
                                <TableHead colSpan={3} className="ps-14 text-sm text-zinc-200">
                                    {t("common_total")}
                                </TableHead>
                                <TableCell className={TABLE_BYTES_CELL_CLASS}>
                                    {formatBytes(shownUsage)}
                                </TableCell>
                            </TableRow>
                        </TableFooter>
                    </Table>
                )}

                <TablePagination pagination={pagination} scrollTargetRef={containerRef} />
            </div>
        </section>
    );
}

function SiteRow({ index, row, share }: { index: number; row: SiteUsageTotal; share: number }) {
    return (
        <TableRow className={TABLE_ROW_CLASS}>
            <TableCell className={TABLE_INDEX_CELL_CLASS}>{index + 1}</TableCell>
            <TableCell>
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
            </TableCell>
            <TableCell>
                <ShareBar share={share} />
            </TableCell>
            <TableCell className={TABLE_BYTES_CELL_CLASS}>{formatBytes(row.bytes)}</TableCell>
        </TableRow>
    );
}
