import { parseSortKey, queryTableRows, type TableQuerySpec } from "@shared/domain/usageTableQuery";
import { useSearchParams } from "react-router";

const QUERY_PARAM = "q";
const SORT_PARAM = "sort";

/**
 * Search text and sort order for a dashboard table, kept in the URL (`?q=&sort=`)
 * so they survive back/forward navigation and carry across scope switches.
 */
export function useTableQuery<Row, SortKey extends string>(
    rows: readonly Row[],
    spec: TableQuerySpec<Row, SortKey>,
) {
    const [searchParams, setSearchParams] = useSearchParams();
    const query = searchParams.get(QUERY_PARAM) ?? "";
    const sort = parseSortKey(spec, searchParams.get(SORT_PARAM));

    const setParam = (name: string, value: string) => {
        setSearchParams(
            (prev) => {
                const next = new URLSearchParams(prev);
                if (value) next.set(name, value);
                else next.delete(name);
                return next;
            },
            { replace: true },
        );
    };

    return {
        query,
        sort,
        rows: queryTableRows(rows, spec, { query, sort }),
        setQuery: (nextQuery: string) => {
            setParam(QUERY_PARAM, nextQuery);
        },
        setSort: (nextSort: SortKey) => {
            setParam(SORT_PARAM, nextSort === spec.defaultSort ? "" : nextSort);
        },
    };
}
