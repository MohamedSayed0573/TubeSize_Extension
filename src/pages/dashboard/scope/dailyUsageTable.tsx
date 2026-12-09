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
import type { SiteDailyUsageEntry } from "@shared/domain/usageAggregation";
import { buildDatePath } from "@shared/extension/routes";
import { formatBytes } from "@shared/utils/format";
import { useRef } from "react";
import { Link } from "react-router";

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
        <section className="flex-1 px-4 pt-4">
            <div
                ref={containerRef}
                className="mx-auto flex max-w-4xl flex-col overflow-hidden rounded-2xl border border-neutral-800 bg-neutral-900"
            >
                <Table className="font-mono text-sm">
                    <TableHeader className="bg-neutral-800/60 text-xs tracking-wider text-neutral-400 uppercase">
                        <TableRow className="border-neutral-800 hover:bg-transparent">
                            <TableHead className="text-center">#</TableHead>
                            <TableHead>{t("common_date")}</TableHead>
                            <TableHead className="w-20/100">{t("common_share")}</TableHead>
                            <TableHead className="w-30/100">{t("common_dataUsed")}</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {pagination.pageItems.map(({ bytes, day }, index) => {
                            const share = totalUsage > 0 ? (bytes / totalUsage) * 100 : 0;
                            return (
                                <TableRow
                                    key={day}
                                    className="border-neutral-800/80 text-stone-200 transition-colors hover:bg-neutral-800/50"
                                >
                                    <TableCell className="text-center text-neutral-500">
                                        {pagination.startIndex + index + 1}
                                    </TableCell>
                                    <TableCell className="hover:underline">
                                        <Link to={buildDatePath(day)}>{day}</Link>
                                    </TableCell>
                                    <TableCell className="text-neutral-400">
                                        {share.toFixed(1)}%
                                    </TableCell>
                                    <TableCell className="font-medium">
                                        {formatBytes(bytes)}
                                    </TableCell>
                                </TableRow>
                            );
                        })}
                    </TableBody>
                    <TableFooter className="border-neutral-800 bg-neutral-800/40">
                        <TableRow className="border-0 hover:bg-transparent">
                            <TableHead colSpan={2} className="text-center text-sm text-stone-200">
                                {t("common_total")}
                            </TableHead>
                            <TableCell className="text-center text-stone-100" colSpan={2}>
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
