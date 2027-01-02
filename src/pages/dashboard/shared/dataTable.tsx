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
import { cn } from "@shared/utils/utils";
import { FlexRender, type RowData } from "@tanstack/react-table";
import type { RefObject } from "react";

import { t } from "@/i18n/t";

import { BytesWithSplit } from "./bytesWithSplit";
import TablePagination from "./tablePagination";
import {
    TABLE_BYTES_CELL_CLASS,
    TABLE_FOOTER_CLASS,
    TABLE_HEAD_ROW_CLASS,
    TABLE_HEADER_CLASS,
    TABLE_INDEX_CELL_CLASS,
    TABLE_ROW_CLASS,
} from "./tableStyles";

export default function DataTable<TData extends RowData>({
    table,
    totalBytes,
    uploadedBytes,
    scrollTargetRef,
}: {
    table: DashboardTable<TData>;
    totalBytes?: number;
    uploadedBytes?: number;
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
                            <TableHead className="w-12 text-center">#</TableHead>
                            {group.headers.map((header) => (
                                <TableHead
                                    key={header.id}
                                    className={header.column.columnDef.meta?.headClassName}
                                >
                                    <FlexRender header={header} />
                                </TableHead>
                            ))}
                        </TableRow>
                    ))}
                </TableHeader>
                <TableBody>
                    {table.getRowModel().rows.map((row, index) => (
                        <TableRow key={row.id} className={cn("group/row", TABLE_ROW_CLASS)}>
                            <TableCell className={TABLE_INDEX_CELL_CLASS}>
                                {firstRowNumber + index}
                            </TableCell>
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
                                <BytesWithSplit
                                    totalBytes={totalBytes}
                                    uploadedBytes={uploadedBytes}
                                />
                            </TableCell>
                        </TableRow>
                    </TableFooter>
                )}
            </Table>
            <TablePagination table={table} scrollTargetRef={scrollTargetRef} />
        </>
    );
}
