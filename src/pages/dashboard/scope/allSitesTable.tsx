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
import { isFirefox } from "@lib/browser";
import type { SiteUsageTotal } from "@lib/domain";
import { formatBytes } from "@lib/format";
import { aggregateSitesUsage } from "@lib/usage";
import TablePagination from "@pages/dashboard/shared/tablePagination";
import { Globe } from "lucide-react";
import { useMemo, useRef } from "react";

import type { SiteUsage } from "@/db";
import { t } from "@/i18n/t";

export default function AllSitesTable({ usage }: { usage: SiteUsage[] }) {
    const containerRef = useRef<HTMLDivElement>(null);
    const rows = useMemo(() => aggregateSitesUsage(usage), [usage]);
    const totalUsage = useMemo(() => rows.reduce((total, { bytes }) => total + bytes, 0), [rows]);
    const pagination = usePagination(rows);

    return (
        <section className="flex-1 px-4 py-4">
            <div
                ref={containerRef}
                className="mx-auto flex max-w-4xl flex-col overflow-hidden rounded-2xl border border-neutral-800 bg-neutral-900"
            >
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

function SiteRow({ index, row, share }: { index: number; row: SiteUsageTotal; share: number }) {
    return (
        <TableRow className="border-neutral-800/80 transition-colors hover:bg-neutral-800/50">
            <TableCell className="text-center text-neutral-500">{index + 1}</TableCell>
            <TableCell>
                <div className="flex items-center gap-2.5">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-neutral-700 bg-neutral-950 p-1">
                        {isFirefox() ? (
                            // Placeholder: no icon endpoint on Firefox, and
                            // fetching here would contact closed-tab sites.
                            <Globe className="h-full w-full rounded-sm" />
                        ) : (
                            <SiteIcon
                                origin={row.origin}
                                className="h-full w-full rounded-sm"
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
