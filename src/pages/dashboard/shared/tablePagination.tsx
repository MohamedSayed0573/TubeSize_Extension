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
            className="flex flex-wrap items-center justify-between gap-3 border-t border-neutral-800 bg-neutral-900/80 px-4 py-3 font-mono text-xs text-neutral-400"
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
                            className="h-7 min-w-16 border-neutral-700 bg-neutral-950 font-mono text-xs text-stone-200"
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

                <span className="whitespace-nowrap text-stone-300">
                    {t("dashboard_pagination_pageOf", [page, totalPages])}
                </span>

                <div className="flex items-center gap-1">
                    <Button
                        type="button"
                        variant="outline"
                        size="icon-sm"
                        className="border-neutral-700 bg-neutral-950 text-stone-200 hover:bg-neutral-800 hover:text-stone-100"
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
                        className="border-neutral-700 bg-neutral-950 text-stone-200 hover:bg-neutral-800 hover:text-stone-100"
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
                        className="border-neutral-700 bg-neutral-950 text-stone-200 hover:bg-neutral-800 hover:text-stone-100"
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
                        className="border-neutral-700 bg-neutral-950 text-stone-200 hover:bg-neutral-800 hover:text-stone-100"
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
