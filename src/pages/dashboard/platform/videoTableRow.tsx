import type { PlatformId } from "@app-types/types";
import {
    TABLE_BYTES_CELL_CLASS,
    TABLE_INDEX_CELL_CLASS,
    TABLE_ROW_CLASS,
} from "@pages/dashboard/shared/tableStyles";
import {
    buildPlatformVideoUrl,
    getPlatformDisplayName,
    toVideoKey,
} from "@shared/domain/platformUrl";
import type { PlatformWatchRow } from "@shared/domain/usageAggregation";
import { buildDatePath } from "@shared/extension/routes";
import { formatBytes } from "@shared/utils/format";
import { cn } from "@shared/utils/utils";
import { Link } from "react-router";

import { AspectRatio } from "@/components/ui/aspect-ratio";
import { TableCell, TableRow } from "@/components/ui/table";
import { t } from "@/i18n/t";

import DeleteDataButton from "../shared/deleteDataButton";
import { PLATFORM_THEME } from "./platformTheme";

export default function VideoTableRow({
    videoDetails,
    index,
    platform,
}: {
    videoDetails: PlatformWatchRow;
    index: number;
    platform: PlatformId;
}) {
    const {
        date,
        usage,
        channelName,
        channelUrl,
        mediaId,
        contentType,
        url: storedUrl,
    } = videoDetails;
    const url = storedUrl || buildPlatformVideoUrl(platform, mediaId, contentType, channelName);

    const imageUrl = videoDetails.thumbnailUrl || PLATFORM_THEME[platform].placeholderImage;
    const videoTitle = videoDetails.title || getPlatformDisplayName(platform);

    return (
        <TableRow className={cn("group/row", TABLE_ROW_CLASS)}>
            <TableCell className={TABLE_INDEX_CELL_CLASS}>{index}</TableCell>

            <TableCell className="p-3">
                <div className="flex min-w-0 items-center gap-4">
                    <AspectRatio
                        ratio={16 / 9}
                        className="bg-dash-bg ring-dash-border w-28 shrink-0 overflow-hidden rounded-md ring-1"
                    >
                        <a target="_blank" rel="noreferrer" href={url} tabIndex={-1}>
                            <img
                                className="size-full object-cover"
                                src={imageUrl}
                                alt={t("common_video")}
                                loading="lazy"
                                decoding="async"
                                onError={(e) => {
                                    e.currentTarget.src = PLATFORM_THEME[platform].placeholderImage;
                                }}
                            />
                        </a>
                    </AspectRatio>

                    <div className="flex min-w-0 flex-col gap-1">
                        <a
                            href={url}
                            target="_blank"
                            rel="noreferrer"
                            className="hover:text-dash-accent line-clamp-2 font-medium text-zinc-100"
                        >
                            {videoTitle}
                        </a>
                        <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-zinc-400">
                            {videoDetails.channelName && (
                                <span className="truncate">
                                    {channelUrl ? (
                                        <a
                                            className="hover:text-zinc-100 hover:underline"
                                            href={channelUrl}
                                            target="_blank"
                                            rel="noreferrer"
                                        >
                                            {videoDetails.channelName}
                                        </a>
                                    ) : (
                                        videoDetails.channelName
                                    )}
                                </span>
                            )}
                            {videoDetails.channelName && (
                                <span aria-hidden="true" className="text-zinc-600">
                                    ·
                                </span>
                            )}
                            <Link
                                className="font-mono no-underline hover:text-zinc-100 hover:underline"
                                to={buildDatePath(date)}
                            >
                                {date}
                            </Link>
                        </div>
                    </div>
                </div>
            </TableCell>

            <TableCell className={TABLE_BYTES_CELL_CLASS}>{formatBytes(usage)}</TableCell>

            <TableCell className="text-center">
                <DeleteDataButton
                    iconOnly
                    label={t("dashboard_deleteVideo")}
                    warning={t("dashboard_deleteVideoWarning", [videoTitle, date])}
                    deletion={{
                        type: "video",
                        day: date,
                        videoKey: toVideoKey(platform, mediaId),
                    }}
                />
            </TableCell>
        </TableRow>
    );
}
