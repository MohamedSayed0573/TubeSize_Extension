import type { PlatformId } from "@app-types/types";
import {
    buildPlatformVideoUrl,
    getPlatformDisplayName,
    toVideoKey,
} from "@shared/domain/platformUrl";
import type { PlatformWatchRow } from "@shared/domain/usageAggregation";
import { buildDatePath } from "@shared/extension/routes";
import { Link } from "react-router";

import { AspectRatio } from "@/components/ui/aspect-ratio";
import { t } from "@/i18n/t";

import DeleteDataButton from "../shared/deleteDataButton";
import { PLATFORM_THEME } from "./platformTheme";

interface VideoCellProps {
    video: PlatformWatchRow;
    platform: PlatformId;
}

export function VideoCell({ video, platform }: VideoCellProps) {
    const { date, channelName, channelUrl, mediaId, contentType, url: storedUrl } = video;
    const url = storedUrl || buildPlatformVideoUrl(platform, mediaId, contentType, channelName);
    const { placeholderImage } = PLATFORM_THEME[platform];

    return (
        <div className="flex min-w-0 items-center gap-4">
            <AspectRatio
                ratio={16 / 9}
                className="bg-dash-bg ring-dash-border w-28 shrink-0 overflow-hidden rounded-md ring-1"
            >
                <a target="_blank" rel="noreferrer" href={url} tabIndex={-1}>
                    <img
                        className="size-full object-cover"
                        src={video.thumbnailUrl || placeholderImage}
                        alt={t("common_video")}
                        loading="lazy"
                        decoding="async"
                        onError={(e) => {
                            e.currentTarget.src = placeholderImage;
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
                    {video.title || getPlatformDisplayName(platform)}
                </a>
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-zinc-400">
                    {channelName && (
                        <span className="truncate">
                            {channelUrl ? (
                                <a
                                    className="hover:text-zinc-100 hover:underline"
                                    href={channelUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                >
                                    {channelName}
                                </a>
                            ) : (
                                channelName
                            )}
                        </span>
                    )}
                    {channelName && (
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
    );
}

export function DeleteVideoCell({ video, platform }: VideoCellProps) {
    const { date, mediaId, title } = video;

    return (
        <DeleteDataButton
            iconOnly
            label={t("dashboard_deleteVideo")}
            warning={t("dashboard_deleteVideoWarning", [
                title || getPlatformDisplayName(platform),
                date,
            ])}
            deletion={{ type: "video", day: date, videoKey: toVideoKey(platform, mediaId) }}
        />
    );
}
