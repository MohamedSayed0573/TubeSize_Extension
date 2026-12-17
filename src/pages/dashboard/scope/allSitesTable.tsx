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
import type { SiteUsageTotal } from "@shared/domain/domain";
import { aggregateSitesUsage } from "@shared/domain/usageAggregation";
import { isFirefox } from "@shared/extension/browser";
import { formatBytes } from "@shared/utils/format";
import { Globe } from "lucide-react";
import { useRef } from "react";

import type { SiteUsage } from "@/db";
import { t } from "@/i18n/t";

export default function AllSitesTable({ usage }: { usage: SiteUsage[] }) {
    const containerRef = useRef<HTMLDivElement>(null);
    const rows = aggregateSitesUsage(usage);
    const totalUsage = rows.reduce((total, { bytes }) => total + bytes, 0);
    const pagination = usePagination(rows);

    return (
        <section>
            <div ref={containerRef} className={TABLE_PANEL_CLASS}>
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
                                {formatBytes(totalUsage)}
                            </TableCell>
                        </TableRow>
                    </TableFooter>
                </Table>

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
                    <span className="block truncate text-zinc-100">{row.site}</span>
                </div>
            </TableCell>
            <TableCell>
                <ShareBar share={share} />
            </TableCell>
            <TableCell className={TABLE_BYTES_CELL_CLASS}>{formatBytes(row.bytes)}</TableCell>
        </TableRow>
    );
}
