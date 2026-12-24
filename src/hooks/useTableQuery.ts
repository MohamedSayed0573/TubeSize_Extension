import type { SortingState } from "@tanstack/react-table";
import { useNavigate, useSearchParams } from "react-router";

const QUERY_PARAM = "q";
const SORT_PARAM = "sort";

/** Search text and sort choice of one table, kept in the page address (`?q=&sort=`). */
export function useTableQuery<SortKey extends string>(
    sorts: Readonly<Record<SortKey, SortingState>>,
    defaultSort: SortKey,
) {
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const query = searchParams.get(QUERY_PARAM) ?? "";
    const isSortKey = (value: string | null): value is SortKey =>
        value !== null && Object.hasOwn(sorts, value);
    const requestedSort = searchParams.get(SORT_PARAM);
    const sort = isSortKey(requestedSort) ? requestedSort : defaultSort;

    const setParam = async (name: string, value: string) => {
        const next = new URLSearchParams(searchParams);
        if (value) next.set(name, value);
        else next.delete(name);
        await navigate({ search: next.toString() }, { replace: true });
    };

    return {
        query,
        sort,
        sorting: sorts[sort],
        setQuery: (nextQuery: string) => setParam(QUERY_PARAM, nextQuery),
        setSort: (nextSort: SortKey) => {
            void setParam(SORT_PARAM, nextSort === defaultSort ? "" : nextSort);
        },
    };
}
