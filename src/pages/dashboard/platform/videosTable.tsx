import type { PlatformId } from "@app-types/types";
import { usePagination } from "@hooks/usePagination";
import { useWatchHistoryMetadataBackfill } from "@hooks/useUsage";
import TablePagination from "@pages/dashboard/shared/tablePagination";
import type { PlatformWatchRow } from "@shared/domain/usageAggregation";
import { useRef } from "react";

import { Table, TableBody, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { t } from "@/i18n/t";

import VideoTableRow from "./videoTableRow";

export default function VideosTable({
    rows,
    platform,
}: {
    rows: PlatformWatchRow[];
    platform: PlatformId;
}) {
    const containerRef = useRef<HTMLDivElement>(null);
    const pagination = usePagination(rows);
    useWatchHistoryMetadataBackfill(platform, pagination.pageItems);

    return (
        <div ref={containerRef} className="flex flex-1 flex-col justify-between">
            <Table className="font-mono">
                <TableHeader className="uppercase">
                    <TableRow>
                        <TableHead className="text-center">#</TableHead>
                        <TableHead className="ps-4">{t("common_video")}</TableHead>
                        <TableHead>{t("common_dataUsed")}</TableHead>
                        <TableHead>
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
    );
}
