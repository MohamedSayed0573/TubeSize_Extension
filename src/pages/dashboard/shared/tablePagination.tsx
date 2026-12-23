import { type DashboardTable, PAGE_SIZES } from "@hooks/useDashboardTable";
import type { RowData } from "@tanstack/react-table";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import type { RefObject } from "react";

import { Button } from "@/components/ui/button";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { t } from "@/i18n/t";

function scrollTableTopIntoView(element: HTMLElement | null) {
    if (!element || typeof element.scrollIntoView !== "function") return;
    if (element.getBoundingClientRect().top < 0) {
        element.scrollIntoView({ block: "start", behavior: "smooth" });
    }
}

export default function TablePagination<TData extends RowData>({
    table,
    scrollTargetRef,
}: {
    table: DashboardTable<TData>;
    scrollTargetRef: RefObject<HTMLElement | null>;
}) {
    const rowCount = table.getRowCount();
    if (rowCount <= PAGE_SIZES[0]) return null;

    const { pageIndex, pageSize } = table.state.pagination;
    const firstRow = pageIndex * pageSize;
    const isFirstPage = !table.getCanPreviousPage();
    const isLastPage = !table.getCanNextPage();

    const changePage = (goToPage: () => void) => {
        goToPage();
        scrollTableTopIntoView(scrollTargetRef.current);
    };

    return (
        <nav
            aria-label={t("dashboard_pagination_nav")}
            className="border-dash-border bg-dash-surface-raised flex flex-wrap items-center justify-between gap-3 border-t px-4 py-2.5 text-xs text-zinc-400"
        >
            <span className="whitespace-nowrap">
                {t("dashboard_pagination_showing", [
                    firstRow + 1,
                    Math.min(firstRow + pageSize, rowCount),
                    rowCount,
                ])}
            </span>

            <div className="flex flex-wrap items-center gap-4">
                <div className="flex items-center gap-2">
                    <span className="whitespace-nowrap">
                        {t("dashboard_pagination_rowsPerPage")}
                    </span>
                    <Select
                        value={String(pageSize)}
                        items={PAGE_SIZES.map((size) => ({
                            value: String(size),
                            label: String(size),
                        }))}
                        onValueChange={(value) => {
                            if (value)
                                table.setPagination({ pageIndex: 0, pageSize: Number(value) });
                        }}
                    >
                        <SelectTrigger
                            size="sm"
                            className="border-dash-border-strong bg-dash-bg h-7 min-w-16 font-mono text-xs text-zinc-200"
                            aria-label={t("dashboard_pagination_rowsPerPage")}
                        >
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {PAGE_SIZES.map((size) => (
                                <SelectItem key={size} value={String(size)}>
                                    {size}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>

                <span className="whitespace-nowrap text-zinc-200">
                    {t("dashboard_pagination_pageOf", [pageIndex + 1, table.getPageCount()])}
                </span>

                <div className="flex items-center gap-1">
                    <Button
                        type="button"
                        variant="outline"
                        size="icon-sm"
                        className="border-dash-border-strong bg-dash-bg hover:bg-dash-surface text-zinc-200 hover:text-zinc-50"
                        aria-label={t("dashboard_pagination_first")}
                        disabled={isFirstPage}
                        onClick={() => changePage(table.firstPage)}
                    >
                        <ChevronsLeft className="size-3.5 rtl:rotate-180" />
                    </Button>
                    <Button
                        type="button"
                        variant="outline"
                        size="icon-sm"
                        className="border-dash-border-strong bg-dash-bg hover:bg-dash-surface text-zinc-200 hover:text-zinc-50"
                        aria-label={t("dashboard_pagination_previous")}
                        disabled={isFirstPage}
                        onClick={() => changePage(table.previousPage)}
                    >
                        <ChevronLeft className="size-3.5 rtl:rotate-180" />
                    </Button>
                    <Button
                        type="button"
                        variant="outline"
                        size="icon-sm"
                        className="border-dash-border-strong bg-dash-bg hover:bg-dash-surface text-zinc-200 hover:text-zinc-50"
                        aria-label={t("dashboard_pagination_next")}
                        disabled={isLastPage}
                        onClick={() => changePage(table.nextPage)}
                    >
                        <ChevronRight className="size-3.5 rtl:rotate-180" />
                    </Button>
                    <Button
                        type="button"
                        variant="outline"
                        size="icon-sm"
                        className="border-dash-border-strong bg-dash-bg hover:bg-dash-surface text-zinc-200 hover:text-zinc-50"
                        aria-label={t("dashboard_pagination_last")}
                        disabled={isLastPage}
                        onClick={() => changePage(table.lastPage)}
                    >
                        <ChevronsRight className="size-3.5 rtl:rotate-180" />
                    </Button>
                </div>
            </div>
        </nav>
    );
}
