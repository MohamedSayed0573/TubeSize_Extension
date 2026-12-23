import {
    columnFilteringFeature,
    columnVisibilityFeature,
    createFilteredRowModel,
    createPaginatedRowModel,
    createSortedRowModel,
    globalFilteringFeature,
    rowPaginationFeature,
    rowSortingFeature,
    tableFeatures,
    useTable,
    type ColumnDef,
    type ColumnVisibilityState,
    type PaginationState,
    type ReactTable,
    type Row,
    type RowData,
    type SortingState,
} from "@tanstack/react-table";
import { useState } from "react";

interface ColumnLayout {
    headClassName?: string;
    cellClassName?: string;
}

const columnMeta: ColumnLayout = {};

const features = tableFeatures({
    columnFilteringFeature,
    globalFilteringFeature,
    filteredRowModel: createFilteredRowModel(),
    rowSortingFeature,
    sortedRowModel: createSortedRowModel(),
    rowPaginationFeature,
    paginatedRowModel: createPaginatedRowModel(),
    columnVisibilityFeature,
    columnMeta,
});

export type DashboardTableFeatures = typeof features;
export type DashboardColumn<TData extends RowData> = ColumnDef<DashboardTableFeatures, TData>;
export type DashboardTable<TData extends RowData> = ReactTable<DashboardTableFeatures, TData>;

export const PAGE_SIZES = [25, 50, 100] as const;

const NO_SORTING: SortingState = [];
const ALL_VISIBLE: ColumnVisibilityState = {};

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

export function compareText<TData extends RowData>(
    a: Row<DashboardTableFeatures, TData>,
    b: Row<DashboardTableFeatures, TData>,
    columnId: string,
): number {
    return collator.compare(String(a.getValue(columnId)), String(b.getValue(columnId)));
}

function normalizeSearchText(text: string): string {
    return text.normalize("NFKD").replaceAll(/\p{M}/gu, "").toLocaleLowerCase();
}

function matchesSearch(text: string, query: string): boolean {
    const haystack = normalizeSearchText(text);
    return normalizeSearchText(query)
        .split(/\s+/)
        .every((term) => haystack.includes(term));
}

export function useDashboardTable<TData extends RowData>({
    data,
    columns,
    getRowId,
    sorting = NO_SORTING,
    query = "",
    getSearchText,
    columnVisibility = ALL_VISIBLE,
    pageResetKey = "",
}: {
    data: readonly TData[];
    columns: ReadonlyArray<DashboardColumn<TData>>;
    getRowId: (row: TData) => string;
    sorting?: SortingState;
    query?: string;
    getSearchText?: (row: TData) => string;
    columnVisibility?: ColumnVisibilityState;
    /** Returns to page 1 when this, the search or the sort changes. */
    pageResetKey?: string;
}): DashboardTable<TData> {
    const [pagination, setPagination] = useState<PaginationState>({
        pageIndex: 0,
        pageSize: PAGE_SIZES[0],
    });
    const viewKey = [pageResetKey, query, JSON.stringify(sorting)].join("\0");
    const [lastViewKey, setLastViewKey] = useState(viewKey);
    if (viewKey !== lastViewKey) {
        setLastViewKey(viewKey);
        setPagination((current) => ({ ...current, pageIndex: 0 }));
    }

    const table = useTable({
        features,
        data,
        columns,
        getRowId,
        state: { sorting, globalFilter: query, pagination, columnVisibility },
        onPaginationChange: setPagination,
        // Usage updates every few seconds while browsing, which must not move the reader's page.
        autoResetPageIndex: false,
        globalFilterFn: (row, _columnId, search: string) =>
            matchesSearch(getSearchText?.(row.original) ?? "", search),
        // `getSearchText` covers the whole row, so one column is enough to test it.
        getColumnCanGlobalFilter: (column) => column.id === column.table.getAllLeafColumns()[0]?.id,
    });

    const lastPageIndex = Math.max(0, table.getPageCount() - 1);
    if (pagination.pageIndex > lastPageIndex) {
        setPagination((current) => ({ ...current, pageIndex: lastPageIndex }));
    }

    return table;
}
