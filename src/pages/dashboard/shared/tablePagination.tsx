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

interface TablePaginationProps {
    page: number;
    totalPages: number;
    pageSize: number;
    pageSizeOptions: readonly number[];
    totalItems: number;
    startIndex: number;
    endIndex: number;
    onPageChange: (page: number) => void;
    onPageSizeChange: (pageSize: number) => void;
    scrollTargetRef?: RefObject<HTMLElement | null>;
}

export default function TablePagination({
    page,
    totalPages,
    pageSize,
    pageSizeOptions,
    totalItems,
    startIndex,
    endIndex,
    onPageChange,
    onPageSizeChange,
    scrollTargetRef,
}: TablePaginationProps) {
    const isFirstPage = page <= 1;
    const isLastPage = page >= totalPages;

    const handlePageChange = (nextPage: number) => {
        onPageChange(nextPage);
        scrollTableTopIntoView(scrollTargetRef?.current ?? null);
    };

    return (
        <nav
            aria-label={t("dashboard_pagination_nav")}
            className="border-dash-border bg-dash-surface-raised flex flex-wrap items-center justify-between gap-3 border-t px-4 py-2.5 text-xs text-zinc-400"
        >
            <span className="whitespace-nowrap">
                {t("dashboard_pagination_showing", [startIndex + 1, endIndex, totalItems])}
            </span>

            <div className="flex flex-wrap items-center gap-4">
                <div className="flex items-center gap-2">
                    <span className="whitespace-nowrap">
                        {t("dashboard_pagination_rowsPerPage")}
                    </span>
                    <Select
                        value={String(pageSize)}
                        items={pageSizeOptions.map((size) => ({
                            value: String(size),
                            label: String(size),
                        }))}
                        onValueChange={(value) => {
                            if (value) onPageSizeChange(Number(value));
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
                            {pageSizeOptions.map((size) => (
                                <SelectItem key={size} value={String(size)}>
                                    {size}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>

                <span className="whitespace-nowrap text-zinc-200">
                    {t("dashboard_pagination_pageOf", [page, totalPages])}
                </span>

                <div className="flex items-center gap-1">
                    <Button
                        type="button"
                        variant="outline"
                        size="icon-sm"
                        className="border-dash-border-strong bg-dash-bg hover:bg-dash-surface text-zinc-200 hover:text-zinc-50"
                        aria-label={t("dashboard_pagination_first")}
                        disabled={isFirstPage}
                        onClick={() => handlePageChange(1)}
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
                        onClick={() => handlePageChange(page - 1)}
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
                        onClick={() => handlePageChange(page + 1)}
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
                        onClick={() => handlePageChange(totalPages)}
                    >
                        <ChevronsRight className="size-3.5 rtl:rotate-180" />
                    </Button>
                </div>
            </div>
        </nav>
    );
}
