import type { MediaEstimate } from "@app-types/platforms.types";
import type { PopupTarget } from "@hooks/usePopupTarget";
import { requestMediaEstimate, requestPageVideoEstimate } from "@lib/mediaEstimate";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { type ReactNode, useState } from "react";

import Spinner from "@/components/spinner";
import useCurrentQuality from "@/hooks/useCurrentQuality";
import { t } from "@/i18n/t";

import Header from "./header";
import FormatView from "./platforms/formatView";
import MediaEstimateErrorCard from "./platforms/mediaEstimateErrorCard";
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

    const { currentQuality: tabQuality } = useCurrentQuality(
        target.kind === "platform-video" ? target.tabId : undefined,
    );
    const currentQuality =
        target.kind === "platform-video" ? tabQuality?.quality : activeVideo?.currentResolution;

    const retryKey = target.kind === "platform-video" ? target.tabUrl : activeVideo!.id;
    const [retryingError, setRetryingError] = useState<{
        key: string;
        error: unknown;
    } | null>(null);

    const { isPending, isError, isFetching, data: estimate, error, refetch } = query;

    const activeError = isError
        ? error
        : isFetching && retryingError?.key === retryKey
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
    let content: ReactNode;

    if (activeError !== null) {
        content = (
            <MediaEstimateErrorCard
                error={activeError}
                isRetrying={isFetching}
                onRetry={() => {
                    setRetryingError({ key: retryKey, error: activeError });
                    void refetch().finally(() => {
                        setRetryingError((current) => (current?.key === retryKey ? null : current));
                    });
                }}
            />
        );
    } else if (isPending || !estimate) {
        content = <Spinner />;
    } else {
        headerEstimate = estimate;
        content = <FormatView estimate={estimate} currentQuality={currentQuality} />;
    }

    return (
        <>
            <Header estimate={headerEstimate} fallbackTitle={activeVideo?.title} />
            <PopupViewContainer tabUrl={target.tabUrl}>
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
