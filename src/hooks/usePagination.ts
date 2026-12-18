import { useState } from "react";

const DEFAULT_PAGE_SIZE = 25;
const PAGE_SIZE_OPTIONS = [25, 50, 100] as const;

export interface PaginationState<T> {
    page: number;
    pageSize: number;
    pageSizeOptions: readonly number[];
    totalItems: number;
    totalPages: number;
    startIndex: number;
    endIndex: number;
    pageItems: T[];
    shouldPaginate: boolean;
    setPage: (page: number) => void;
    setPageSize: (pageSize: number) => void;
}

export function usePagination<T>(
    items: readonly T[],
    options: {
        defaultPageSize?: number;
        pageSizeOptions?: readonly number[];
        /** Returns to page 1 whenever this value changes (e.g. a new search query). */
        resetKey?: string;
    } = {},
): PaginationState<T> {
    const pageSizeOptions = options.pageSizeOptions ?? PAGE_SIZE_OPTIONS;
    const minPageSize = Math.min(...pageSizeOptions);
    const defaultPageSize = options.defaultPageSize ?? DEFAULT_PAGE_SIZE;

    const [rawPage, setRawPage] = useState(1);
    const [pageSize, setRawPageSize] = useState(defaultPageSize);
    const [lastResetKey, setLastResetKey] = useState(options.resetKey);
    if (options.resetKey !== lastResetKey) {
        setLastResetKey(options.resetKey);
        setRawPage(1);
    }

    const totalItems = items.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
    const page = Math.min(Math.max(1, rawPage), totalPages);
    const startIndex = totalItems === 0 ? 0 : (page - 1) * pageSize;
    const endIndex = Math.min(startIndex + pageSize, totalItems);
    const shouldPaginate = totalItems > minPageSize;

    const pageItems = items.slice(startIndex, endIndex);

    const setPage = (nextPage: number) => {
        if (!Number.isFinite(nextPage)) return;
        const clamped = Math.min(Math.max(1, Math.trunc(nextPage)), totalPages);
        setRawPage(clamped);
    };

    const setPageSize = (nextPageSize: number) => {
        if (!Number.isFinite(nextPageSize) || nextPageSize < 1) return;
        setRawPageSize(Math.trunc(nextPageSize));
        setRawPage(1);
    };

    return {
        page,
        pageSize,
        pageSizeOptions,
        totalItems,
        totalPages,
        startIndex,
        endIndex,
        pageItems,
        shouldPaginate,
        setPage,
        setPageSize,
    };
}
