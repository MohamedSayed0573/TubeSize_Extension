import {
    Table,
    TableBody,
    TableCell,
    TableFooter,
    TableHead,
    TableHeader,
    TableRow,
} from "@components/ui/table";
import type { DashboardTable } from "@hooks/useDashboardTable";
import { formatBytes } from "@shared/utils/format";
import { cn } from "@shared/utils/utils";
import { FlexRender, type RowData } from "@tanstack/react-table";
import type { RefObject } from "react";

import { t } from "@/i18n/t";

import TablePagination from "./tablePagination";
import {
    TABLE_BYTES_CELL_CLASS,
    TABLE_FOOTER_CLASS,
    TABLE_HEAD_ROW_CLASS,
    TABLE_HEADER_CLASS,
    TABLE_INDEX_CELL_CLASS,
    TABLE_ROW_CLASS,
} from "./tableStyles";

const ARIA_SORT = { asc: "ascending", desc: "descending", none: undefined } as const;

function scrollRowIntoView(row: HTMLTableRowElement | null) {
    row?.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

export default function DataTable<TData extends RowData>({
    table,
    totalBytes,
    showRowNumbers = true,
    highlightedRowId,
    scrollTargetRef,
}: {
    table: DashboardTable<TData>;
    totalBytes?: number;
    showRowNumbers?: boolean;
    highlightedRowId?: string;
    scrollTargetRef: RefObject<HTMLElement | null>;
}) {
    const { pageIndex, pageSize } = table.state.pagination;
    const firstRowNumber = pageIndex * pageSize + 1;

    return (
        <>
            <Table className="text-sm">
                <TableHeader className={TABLE_HEADER_CLASS}>
                    {table.getHeaderGroups().map((group) => (
                        <TableRow key={group.id} className={TABLE_HEAD_ROW_CLASS}>
                            {showRowNumbers && (
                                <TableHead className="w-12 text-center">#</TableHead>
                            )}
                            {group.headers.map((header) => (
                                <TableHead
                                    key={header.id}
                                    className={header.column.columnDef.meta?.headClassName}
                                    aria-sort={ARIA_SORT[header.column.getIsSorted() || "none"]}
                                >
                                    <FlexRender header={header} />
                                </TableHead>
                            ))}
                        </TableRow>
                    ))}
                </TableHeader>
                <TableBody>
                    {table.getRowModel().rows.map((row, index) => (
                        <TableRow
                            key={row.id}
                            ref={row.id === highlightedRowId ? scrollRowIntoView : undefined}
                            aria-current={row.id === highlightedRowId || undefined}
                            className={cn(
                                "group/row",
                                TABLE_ROW_CLASS,
                                row.id === highlightedRowId && "bg-dash-accent-muted",
                            )}
                        >
                            {showRowNumbers && (
                                <TableCell className={TABLE_INDEX_CELL_CLASS}>
                                    {firstRowNumber + index}
                                </TableCell>
                            )}
                            {row.getVisibleCells().map((cell) => (
                                <TableCell
                                    key={cell.id}
                                    className={cell.column.columnDef.meta?.cellClassName}
                                >
                                    <FlexRender cell={cell} />
                                </TableCell>
                            ))}
                        </TableRow>
                    ))}
                </TableBody>
                {totalBytes !== undefined && (
                    <TableFooter className={TABLE_FOOTER_CLASS}>
                        <TableRow className="border-0 hover:bg-transparent">
                            <TableHead
                                colSpan={table.getVisibleLeafColumns().length}
                                className="ps-14 text-sm text-zinc-200"
                            >
                                {t("common_total")}
                            </TableHead>
                            <TableCell className={TABLE_BYTES_CELL_CLASS}>
                                {formatBytes(totalBytes)}
                            </TableCell>
                        </TableRow>
                    </TableFooter>
                )}
            </Table>
            <TablePagination table={table} scrollTargetRef={scrollTargetRef} />
        </>
    );
}
