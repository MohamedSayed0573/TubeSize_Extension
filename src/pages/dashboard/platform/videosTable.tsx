import type { PlatformId } from "@app-types/types";
import {
    compareText,
    type DashboardTableFeatures,
    useDashboardTable,
} from "@hooks/useDashboardTable";
import { useTableQuery } from "@hooks/useTableQuery";
import { useWatchHistoryMetadataBackfill } from "@hooks/useUsage";
import DataTable from "@pages/dashboard/shared/dataTable";
import NoUsageData from "@pages/dashboard/shared/noUsageData";
import TableToolbar, { NoSearchResults } from "@pages/dashboard/shared/tableToolbar";
import { BYTES_COLUMN_LAYOUT } from "@pages/dashboard/shared/usageColumns";
import { isMetadataMissingOrInvalid, type PlatformWatchRow } from "@shared/domain/usageAggregation";
import { formatBytes } from "@shared/utils/format";
import { createColumnHelper, type SortingState } from "@tanstack/react-table";
import { useRef, type ReactNode } from "react";

import { t, type MessageKey } from "@/i18n/t";

import { DeleteVideoCell, VideoCell } from "./videoCells";

type VideoSortKey = "largest" | "smallest" | "newest" | "oldest" | "title";

const SORTS: Record<VideoSortKey, SortingState> = {
    largest: [{ id: "usage", desc: true }],
    smallest: [{ id: "usage", desc: false }],
    newest: [
        { id: "date", desc: true },
        { id: "usage", desc: true },
    ],
    oldest: [
        { id: "date", desc: false },
        { id: "usage", desc: true },
    ],
    title: [{ id: "title", desc: false }],
};

const SORT_LABELS: Record<VideoSortKey, MessageKey> = {
    largest: "dashboard_sort_largest",
    smallest: "dashboard_sort_smallest",
    newest: "dashboard_sort_newest",
    oldest: "dashboard_sort_oldest",
    title: "dashboard_sort_title",
};

/** The date is shown under the title, so its column only exists to sort by. */
const COLUMN_VISIBILITY = { date: false };

const helper = createColumnHelper<DashboardTableFeatures, PlatformWatchRow>();

function createColumns(platform: PlatformId) {
    return helper.columns([
        helper.accessor((video) => video.title || undefined, {
            id: "title",
            header: () => t("common_video"),
            cell: ({ row }) => <VideoCell video={row.original} platform={platform} />,
            sortFn: compareText,
            sortUndefined: "last",
            meta: { headClassName: "ps-3", cellClassName: "p-3" },
        }),
        helper.accessor("date", {}),
        helper.accessor("usage", {
            header: () => t("common_dataUsed"),
            cell: ({ row }) => formatBytes(row.original.usage),
            meta: BYTES_COLUMN_LAYOUT,
        }),
        helper.display({
            id: "delete",
            header: () => <span className="sr-only">{t("dashboard_deleteVideo")}</span>,
            cell: ({ row }) => <DeleteVideoCell video={row.original} platform={platform} />,
            meta: { headClassName: "w-12", cellClassName: "text-center" },
        }),
    ]);
}

function getRowsSearchCannotMatch(rows: PlatformWatchRow[], query: string, limit: number) {
    if (!query.trim()) return [];
    return rows.filter((row) => isMetadataMissingOrInvalid(row)).slice(0, limit);
}

export default function VideosTable({
    rows,
    platform,
    filters,
    pageResetKey,
}: {
    rows: PlatformWatchRow[];
    platform: PlatformId;
    filters?: ReactNode;
    pageResetKey?: string;
}) {
    const containerRef = useRef<HTMLDivElement>(null);
    const { query, sort, sorting, setQuery, setSort } = useTableQuery(SORTS, "largest");
    const table = useDashboardTable({
        data: rows,
        columns: createColumns(platform),
        getRowId: (video) => `${video.date}-${video.mediaId}`,
        getSearchText: (video) => `${video.title ?? ""}\n${video.channelName ?? ""}`,
        query,
        sorting,
        columnVisibility: COLUMN_VISIBILITY,
        pageResetKey,
    });
    useWatchHistoryMetadataBackfill(platform, [
        ...table.getRowModel().rows.map((row) => row.original),
        ...getRowsSearchCannotMatch(rows, query, table.state.pagination.pageSize),
    ]);
    const hasMatches = table.getRowCount() > 0;

    return (
        <div ref={containerRef} className="flex flex-1 flex-col">
            <TableToolbar
                query={query}
                onQueryChange={setQuery}
                placeholder={t("dashboard_search_videos")}
                sort={sort}
                sortLabels={SORT_LABELS}
                onSortChange={setSort}
                filters={filters}
            />
            {rows.length === 0 && <NoUsageData className="border-0" />}
            {rows.length > 0 && !hasMatches && <NoSearchResults query={query} />}
            {hasMatches && (
                <div className="flex flex-1 flex-col justify-between">
                    <DataTable table={table} scrollTargetRef={containerRef} />
                </div>
            )}
        </div>
    );
}
