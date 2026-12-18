import type { PlatformId } from "@app-types/types";
import { usePagination } from "@hooks/usePagination";
import { useTableQuery } from "@hooks/useTableQuery";
import { useWatchHistoryMetadataBackfill } from "@hooks/useUsage";
import NoUsageData from "@pages/dashboard/shared/noUsageData";
import TablePagination from "@pages/dashboard/shared/tablePagination";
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

export default function VideosTable({
    rows,
    platform,
    filters,
    pageResetKey = "",
}: {
    rows: PlatformWatchRow[];
    platform: PlatformId;
    /** Extra toolbar controls, e.g. the platform and date range selects. */
    filters?: ReactNode;
    /** Returns to page 1 when this changes (e.g. the selected platform or scope). */
    pageResetKey?: string;
}) {
    const containerRef = useRef<HTMLDivElement>(null);
    const table = useTableQuery(rows, VIDEO_TABLE_QUERY);
    const pagination = usePagination(table.rows, {
        resetKey: `${pageResetKey}\0${table.query}\0${table.sort}`,
    });
    // Rows without metadata have no title to match, so a search hides them and
    // they would never be repaired. While searching, also repair a page-sized batch.
    const unsearchableRows = table.query.trim()
        ? rows.filter((row) => isMetadataMissingOrInvalid(row)).slice(0, pagination.pageSize)
        : [];
    useWatchHistoryMetadataBackfill(platform, [...pagination.pageItems, ...unsearchableRows]);

    return (
        <div ref={containerRef} className="flex flex-1 flex-col">
            <TableToolbar
                query={table.query}
                onQueryChange={table.setQuery}
                placeholder={t("dashboard_search_videos")}
                sort={table.sort}
                sortLabels={SORT_LABELS}
                onSortChange={table.setSort}
            >
                {filters}
            </TableToolbar>
            {rows.length === 0 && <NoUsageData />}
            {rows.length > 0 && table.rows.length === 0 && <NoSearchResults query={table.query} />}
            {table.rows.length > 0 && (
                <div className="flex flex-1 flex-col justify-between">
                    <Table className="font-mono">
                        <TableHeader className="uppercase">
                            <TableRow>
                                <TableHead className="text-center">#</TableHead>
                                <TableHead className="ps-4">{t("common_video")}</TableHead>
                                <TableHead>{t("common_dataUsed")}</TableHead>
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

                    {pagination.shouldPaginate && (
                        <TablePagination
                            page={pagination.page}
                            totalPages={pagination.totalPages}
                            pageSize={pagination.pageSize}
                            pageSizeOptions={pagination.pageSizeOptions}
                            totalItems={pagination.totalItems}
                            startIndex={pagination.startIndex}
                            endIndex={pagination.endIndex}
                            onPageChange={pagination.setPage}
                            onPageSizeChange={pagination.setPageSize}
                            scrollTargetRef={containerRef}
                        />
                    )}
                </div>
            )}
        </div>
    );
}
