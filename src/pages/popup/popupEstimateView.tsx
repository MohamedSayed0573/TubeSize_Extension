import type { MediaEstimate, PlaylistScope } from "@app-types/platforms.types";
import { usePlaylistEstimate } from "@hooks/usePlaylistEstimate";
import type { PopupTarget } from "@hooks/usePopupTarget";
import { requestMediaEstimate, requestPageVideoEstimate } from "@lib/mediaEstimate";
import { cn } from "@lib/utils";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { type ReactNode, useState } from "react";

import Spinner from "@/components/spinner";
import useCurrentQuality from "@/hooks/useCurrentQuality";
import { t } from "@/i18n/t";

import Header from "./header";
import FormatView from "./platforms/formatView";
import MediaEstimateErrorCard from "./platforms/mediaEstimateErrorCard";
import PlaylistView from "./platforms/playlistView";
import { PopupViewContainer } from "./popupViewContainer";

type EstimableTarget = Extract<PopupTarget, { kind: "platform-video" | "page-videos" }>;

type Props = {
    target: EstimableTarget;
};

export function PopupEstimateView({ target }: Props) {
    const videosKey =
        target.kind === "page-videos" ? target.videos.map((video) => video.id).join("|") : "";
    const videoCount = target.kind === "page-videos" ? target.videos.length : 0;

    const [selection, setSelection] = useState<{ key: string; index: number }>({
        key: videosKey,
        index: 0,
    });
    const activeIndex =
        selection.key === videosKey && selection.index < videoCount ? selection.index : 0;

    const activeVideo = target.kind === "page-videos" ? target.videos[activeIndex] : undefined;

    const estimateRequest =
        target.kind === "platform-video"
            ? { kind: "platform-video" as const, url: target.tabUrl }
            : { kind: "page-videos" as const, video: activeVideo! };

    // Background fetchAndRetry already retries transient 5xx/network failures;
    // fail fast in the popup so deterministic errors and rate-limits/timeouts
    // surface immediately with the manual Retry action.
    // createAppQueryClient sets networkMode: "always" (which defaults refetchOnReconnect
    // to false), so opt back in for remote-backed media estimates.
    const query = useQuery({
        queryKey: ["mediaEstimate", estimateRequest],
        queryFn: () =>
            estimateRequest.kind === "platform-video"
                ? requestMediaEstimate(estimateRequest.url)
                : requestPageVideoEstimate(estimateRequest.video),
        staleTime: 5 * 60_000,
        retry: false,
        refetchOnReconnect: true,
    });

    const hasYoutubePlaylist =
        target.kind === "platform-video" &&
        target.parsed.platform === "youtube" &&
        Boolean(target.parsed.playlistId);
    const playlistIndex =
        target.kind === "platform-video" && target.parsed.platform === "youtube"
            ? target.parsed.playlistIndex
            : undefined;

    const [viewMode, setViewMode] = useState<"video" | "playlist">("video");
    const activeViewMode = hasYoutubePlaylist ? viewMode : "video";
    const [playlistScope, setPlaylistScope] = useState<PlaylistScope>(
        playlistIndex !== undefined && playlistIndex > 1 ? "remaining" : "all",
    );

    const playlistState = usePlaylistEstimate(
        target.tabUrl ?? "",
        hasYoutubePlaylist && activeViewMode === "playlist",
    );

    const { currentQuality: tabQuality } = useCurrentQuality(
        target.kind === "platform-video" ? target.tabId : undefined,
    );
    const currentQuality =
        target.kind === "platform-video" ? tabQuality?.quality : activeVideo?.currentResolution;

    const retryKey =
        activeViewMode === "playlist"
            ? `playlist:${target.tabUrl ?? ""}`
            : target.kind === "platform-video"
              ? target.tabUrl
              : activeVideo!.id;
    const [retryingError, setRetryingError] = useState<{
        key: string;
        error: unknown;
    } | null>(null);

    const { isPending, isError, isFetching, data: estimate, error, refetch } = query;
    const playlistQuery = playlistState.query;

    const activeQueryError = activeViewMode === "playlist" ? playlistQuery.error : error;
    const activeIsError = activeViewMode === "playlist" ? playlistQuery.isError : isError;
    const activeIsFetching = activeViewMode === "playlist" ? playlistQuery.isFetching : isFetching;
    const activeRefetch = activeViewMode === "playlist" ? playlistQuery.refetch : refetch;

    const activeError = activeIsError
        ? activeQueryError
        : activeIsFetching && retryingError?.key === retryKey
          ? retryingError.error
          : null;

    const stepVideo = (delta: number) => {
        if (videoCount <= 1) return;
        setSelection((current) => {
            const baseIndex = current.key === videosKey ? current.index : 0;
            const nextIndex = (baseIndex + delta + videoCount) % videoCount;
            return { key: videosKey, index: nextIndex };
        });
    };

    let headerEstimate: MediaEstimate | undefined;
    let fallbackTitle = activeVideo?.title;
    let content: ReactNode;

    if (activeError !== null) {
        content = (
            <MediaEstimateErrorCard
                error={activeError}
                isRetrying={activeIsFetching}
                onRetry={() => {
                    setRetryingError({ key: retryKey, error: activeError });
                    void activeRefetch().finally(() => {
                        setRetryingError((current) => (current?.key === retryKey ? null : current));
                    });
                }}
            />
        );
    } else if (activeViewMode === "playlist") {
        const snapshot = playlistQuery.data;
        fallbackTitle = snapshot?.title || t("playlist_label");
        if (playlistQuery.isPending || !snapshot) {
            content = <Spinner />;
        } else {
            headerEstimate = snapshot.buckets[playlistScope].estimate;
            content = (
                <PlaylistView
                    snapshot={snapshot}
                    scope={playlistScope}
                    onScopeChange={setPlaylistScope}
                    onResume={() => playlistState.resumeMutation.mutate()}
                    isResuming={playlistState.resumeMutation.isPending}
                    currentQuality={currentQuality}
                />
            );
        }
    } else if (isPending || !estimate) {
        content = <Spinner />;
    } else {
        headerEstimate = estimate;
        content = <FormatView estimate={estimate} currentQuality={currentQuality} />;
    }

    return (
        <>
            <Header estimate={headerEstimate} fallbackTitle={fallbackTitle} />
            <PopupViewContainer tabUrl={target.tabUrl}>
                {hasYoutubePlaylist && (
                    <div
                        role="tablist"
                        data-popup-playlist-tabs=""
                        className="grid grid-cols-2 gap-1 rounded-lg border border-white/10 bg-white/5 p-1"
                    >
                        <button
                            type="button"
                            role="tab"
                            aria-selected={activeViewMode === "video"}
                            onClick={() => setViewMode("video")}
                            className={cn(
                                "cursor-pointer rounded-md px-2 py-1 text-xs font-semibold transition-colors",
                                activeViewMode === "video"
                                    ? "bg-white/15 text-white"
                                    : "text-zinc-400 hover:bg-white/10 hover:text-neutral-100",
                            )}
                        >
                            {t("common_video")}
                        </button>
                        <button
                            type="button"
                            role="tab"
                            aria-selected={activeViewMode === "playlist"}
                            onClick={() => setViewMode("playlist")}
                            className={cn(
                                "cursor-pointer rounded-md px-2 py-1 text-xs font-semibold transition-colors",
                                activeViewMode === "playlist"
                                    ? "bg-white/15 text-white"
                                    : "text-zinc-400 hover:bg-white/10 hover:text-neutral-100",
                            )}
                        >
                            {t("playlist_label")}
                        </button>
                    </div>
                )}
                {videoCount > 1 && (
                    <nav
                        aria-label={t("popup_videoSwitcher_label")}
                        data-popup-switcher=""
                        className="flex items-center justify-between rounded-lg border border-white/10 bg-white/5 px-1.5 py-1"
                    >
                        <button
                            type="button"
                            aria-label={t("popup_videoSwitcher_previous")}
                            onClick={() => stepVideo(-1)}
                            className="flex size-6 cursor-pointer items-center justify-center rounded-md border border-white/10 bg-white/5 text-neutral-100 transition-colors hover:border-white/20 hover:bg-white/15"
                        >
                            <ChevronLeft className="size-3.5 rtl:rotate-180" aria-hidden="true" />
                        </button>
                        <span
                            dir="ltr"
                            className="text-[11px] font-medium text-neutral-200 tabular-nums"
                        >
                            {activeIndex + 1} / {videoCount}
                        </span>
                        <button
                            type="button"
                            aria-label={t("popup_videoSwitcher_next")}
                            onClick={() => stepVideo(1)}
                            className="flex size-6 cursor-pointer items-center justify-center rounded-md border border-white/10 bg-white/5 text-neutral-100 transition-colors hover:border-white/20 hover:bg-white/15"
                        >
                            <ChevronRight className="size-3.5 rtl:rotate-180" aria-hidden="true" />
                        </button>
                    </nav>
                )}
                {content}
            </PopupViewContainer>
        </>
    );
}
