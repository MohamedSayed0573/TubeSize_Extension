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
import type { SiteDailyUsageEntry } from "@shared/domain/usageAggregation";
import { buildDatePath } from "@shared/extension/routes";
import { parseDateKey } from "@shared/utils/dateUtils";
import { formatBytes } from "@shared/utils/format";
import { useRef } from "react";
import { Link } from "react-router";

import { getLanguage } from "@/i18n/language";
import { t } from "@/i18n/t";

export default function DailyUsageTable({
    usage,
    totalUsage,
}: {
    usage: SiteDailyUsageEntry[];
    totalUsage: number;
}) {
    const containerRef = useRef<HTMLDivElement>(null);
    const pagination = usePagination(usage);

    return (
        <section>
            <div ref={containerRef} className={TABLE_PANEL_CLASS}>
                <Table className="text-sm">
                    <TableHeader className={TABLE_HEADER_CLASS}>
                        <TableRow className={TABLE_HEAD_ROW_CLASS}>
                            <TableHead className="w-12 text-center">#</TableHead>
                            <TableHead>{t("common_date")}</TableHead>
                            <TableHead className="w-44">{t("common_share")}</TableHead>
                            <TableHead className="w-36 px-4 text-end">
                                {t("common_dataUsed")}
                            </TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {pagination.pageItems.map(({ bytes, day }, index) => {
                            const share = totalUsage > 0 ? (bytes / totalUsage) * 100 : 0;
                            return (
                                <TableRow key={day} className={TABLE_ROW_CLASS}>
                                    <TableCell className={TABLE_INDEX_CELL_CLASS}>
                                        {pagination.startIndex + index + 1}
                                    </TableCell>
                                    <TableCell>
                                        <div className="flex items-baseline gap-2">
                                            <Link
                                                to={buildDatePath(day)}
                                                className="hover:text-dash-accent font-mono text-zinc-100 hover:underline"
                                            >
                                                {day}
                                            </Link>
                                            <span className="text-xs text-zinc-500">
                                                {parseDateKey(day).toLocaleDateString(
                                                    getLanguage(),
                                                    { weekday: "short" },
                                                )}
                                            </span>
                                        </div>
                                    </TableCell>
                                    <TableCell>
                                        <ShareBar share={share} />
                                    </TableCell>
                                    <TableCell className={TABLE_BYTES_CELL_CLASS}>
                                        {formatBytes(bytes)}
                                    </TableCell>
                                </TableRow>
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
