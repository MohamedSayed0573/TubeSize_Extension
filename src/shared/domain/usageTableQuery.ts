import { getSiteLabel, type SiteUsageTotal } from "./domain";
import type { PlatformWatchRow } from "./usageAggregation";

type Comparator<Row> = (a: Row, b: Row) => number;

export interface TableQuerySpec<Row, SortKey extends string> {
    readonly sorts: Readonly<Record<SortKey, Comparator<Row>>>;
    readonly defaultSort: SortKey;
    readonly searchFields: (row: Row) => ReadonlyArray<string | undefined>;
}

interface TableQuery<SortKey extends string> {
    query: string;
    sort: SortKey;
}

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

function compareText(a: string | undefined, b: string | undefined): number {
    if (!a) return b ? 1 : 0;
    if (!b) return -1;
    return collator.compare(a, b);
}

function normalizeSearchText(text: string): string {
    return text.normalize("NFKD").replaceAll(/\p{M}/gu, "").toLocaleLowerCase();
}

export type SiteSortKey = "largest" | "smallest" | "name";
export type VideoSortKey = "largest" | "smallest" | "newest" | "oldest" | "title";

export const SITE_TABLE_QUERY: TableQuerySpec<SiteUsageTotal, SiteSortKey> = {
    sorts: {
        largest: (a, b) => b.bytes - a.bytes,
        smallest: (a, b) => a.bytes - b.bytes,
        name: (a, b) => compareText(a.site, b.site),
    },
    defaultSort: "largest",
    searchFields: (row) => [row.site, getSiteLabel(row.site)],
};

export const VIDEO_TABLE_QUERY: TableQuerySpec<PlatformWatchRow, VideoSortKey> = {
    sorts: {
        largest: (a, b) => b.usage - a.usage,
        smallest: (a, b) => a.usage - b.usage,
        newest: (a, b) => b.date.localeCompare(a.date) || b.usage - a.usage,
        oldest: (a, b) => a.date.localeCompare(b.date) || b.usage - a.usage,
        title: (a, b) => compareText(a.title, b.title),
    },
    defaultSort: "largest",
    searchFields: (row) => [row.title, row.channelName],
};

export function parseSortKey<SortKey extends string>(
    spec: TableQuerySpec<never, SortKey>,
    raw: string | null,
): SortKey {
    const isSortKey = (value: string | null): value is SortKey =>
        value !== null && Object.hasOwn(spec.sorts, value);
    return isSortKey(raw) ? raw : spec.defaultSort;
}

/**
 * Filters rows whose search fields contain every whitespace-separated term of
 * `query` (case- and diacritic-insensitive), then orders them by `sort`.
 */
export function queryTableRows<Row, SortKey extends string>(
    rows: readonly Row[],
    spec: TableQuerySpec<Row, SortKey>,
    { query, sort }: TableQuery<SortKey>,
): Row[] {
    const terms = normalizeSearchText(query).split(/\s+/).filter(Boolean);
    const matches =
        terms.length === 0
            ? rows
            : rows.filter((row) => {
                  const haystack = normalizeSearchText(
                      spec.searchFields(row).filter(Boolean).join("\n"),
                  );
                  return terms.every((term) => haystack.includes(term));
              });
    return matches.toSorted(spec.sorts[sort]);
}
