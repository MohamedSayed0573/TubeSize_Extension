import type { PlatformId } from "@app-types/types";
import { usePagination } from "@hooks/usePagination";
import { useTableQuery } from "@hooks/useTableQuery";
import { useWatchHistoryMetadataBackfill } from "@hooks/useUsage";
import NoUsageData from "@pages/dashboard/shared/noUsageData";
import TablePagination from "@pages/dashboard/shared/tablePagination";
import { TABLE_HEAD_ROW_CLASS, TABLE_HEADER_CLASS } from "@pages/dashboard/shared/tableStyles";
import TableToolbar, { NoSearchResults } from "@pages/dashboard/shared/tableToolbar";
import { isMetadataMissingOrInvalid, type PlatformWatchRow } from "@shared/domain/usageAggregation";
import { VIDEO_TABLE_QUERY, type VideoSortKey } from "@shared/domain/usageTableQuery";
import { useRef, type ReactNode } from "react";

import { Table, TableBody, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { t, type MessageKey } from "@/i18n/t";

import VideoTableRow from "./videoTableRow";

const SORT_LABELS: Record<VideoSortKey, MessageKey> = {
    largest: "dashboard_sort_largest",
    smallest: "dashboard_sort_smallest",
    newest: "dashboard_sort_newest",
    oldest: "dashboard_sort_oldest",
    title: "dashboard_sort_title",
};

function getRowsSearchCannotMatch(rows: PlatformWatchRow[], query: string, limit: number) {
    if (!query.trim()) return [];
    return rows.filter((row) => isMetadataMissingOrInvalid(row)).slice(0, limit);
}

export default function VideosTable({
    rows,
    platform,
    filters,
    pageResetKey = "",
}: {
    rows: PlatformWatchRow[];
    platform: PlatformId;
    filters?: ReactNode;
    pageResetKey?: string;
}) {
    const containerRef = useRef<HTMLDivElement>(null);
    const table = useTableQuery(rows, VIDEO_TABLE_QUERY);
    const pagination = usePagination(table.rows, {
        pageResetKey: `${pageResetKey}\0${table.query}\0${table.sort}`,
    });
    useWatchHistoryMetadataBackfill(platform, [
        ...pagination.pageItems,
        ...getRowsSearchCannotMatch(rows, table.query, pagination.pageSize),
    ]);

    return (
        <div ref={containerRef} className="flex flex-1 flex-col">
            <TableToolbar
                query={table.query}
                onQueryChange={table.setQuery}
                placeholder={t("dashboard_search_videos")}
                sort={table.sort}
                sortLabels={SORT_LABELS}
                onSortChange={table.setSort}
                filters={filters}
            />
            {rows.length === 0 && <NoUsageData className="border-0" />}
            {rows.length > 0 && table.rows.length === 0 && <NoSearchResults query={table.query} />}
            {table.rows.length > 0 && (
                <div className="flex flex-1 flex-col justify-between">
                    <Table className="text-sm">
                        <TableHeader className={TABLE_HEADER_CLASS}>
                            <TableRow className={TABLE_HEAD_ROW_CLASS}>
                                <TableHead className="w-12 text-center">#</TableHead>
                                <TableHead className="ps-3">{t("common_video")}</TableHead>
                                <TableHead className="w-36 px-4 text-end">
                                    {t("common_dataUsed")}
                                </TableHead>
                                <TableHead className="w-12">
                                    <span className="sr-only">{t("dashboard_deleteVideo")}</span>
                                </TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {pagination.pageItems.map((videoDetails, index) => {
                                return (
                                    <VideoTableRow
                                        key={`${videoDetails.date}-${videoDetails.mediaId}`}
                                        videoDetails={videoDetails}
                                        index={pagination.startIndex + index + 1}
                                        platform={platform}
                                    />
                                );
                            })}
                        </TableBody>
                    </Table>

                    <TablePagination pagination={pagination} scrollTargetRef={containerRef} />
                </div>
            )}
        </div>
    );
}
