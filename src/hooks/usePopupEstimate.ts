import type { MediaEstimate } from "@app-types/platforms.types";
import type { PopupTarget } from "@hooks/usePopupTarget";
import { getSiteLabel } from "@shared/domain/domain";
import { formatEstimateHeader, type HeaderViewData } from "@shared/domain/mediaEstimate";
import { requestMediaEstimate, requestPageVideoEstimate } from "@shared/domain/mediaEstimateClient";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { t } from "@/i18n/t";
import { sendTabMessage } from "@/messaging";

export type EstimablePopupTarget = Extract<PopupTarget, { kind: "platform-video" | "page-videos" }>;

type SharedPopupEstimateChrome = {
    header?: HeaderViewData;
    switcher?: {
        index: number;
        count: number;
        step: (delta: number) => void;
    };
};

export type PopupEstimateState = SharedPopupEstimateChrome &
    (
        | { status: "loading" }
        | { status: "error"; error: unknown; isRetrying: boolean; retry: () => void }
        | { status: "ready"; estimate: MediaEstimate; currentQuality?: number }
    );

export function usePopupEstimate(target: EstimablePopupTarget): PopupEstimateState {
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
    const estimateQuery = useQuery({
        queryKey: ["mediaEstimate", estimateRequest],
        queryFn: () =>
            estimateRequest.kind === "platform-video"
                ? requestMediaEstimate(estimateRequest.url)
                : requestPageVideoEstimate(estimateRequest.video),
        staleTime: 5 * 60_000,
        retry: false,
        refetchOnReconnect: true,
    });

    const platformTabId = target.kind === "platform-video" ? target.tabId : undefined;
    const tabQualityQuery = useQuery({
        queryKey: ["current-quality", platformTabId],
        queryFn: async () => {
            const quality = await sendTabMessage("getCurrentResolution", undefined, {
                tabId: platformTabId!,
            });
            if (!quality) throw new Error("Couldn't get the current quality.");
            return { quality };
        },
        enabled: !!platformTabId,
        retry: 5,
        retryDelay: 500,
    });

    const currentQuality =
        target.kind === "platform-video"
            ? tabQualityQuery.data?.quality
            : activeVideo?.currentResolution;

    const retryKey = target.kind === "platform-video" ? target.tabUrl : activeVideo!.id;
    const [retryingError, setRetryingError] = useState<{
        key: string;
        error: unknown;
    } | null>(null);

    const { isPending, isError, isFetching, data: estimate, error, refetch } = estimateQuery;

    const activeError = isError
        ? error
        : isFetching && retryingError?.key === retryKey
          ? retryingError.error
          : null;

    const step = (delta: number) => {
        if (videoCount <= 1) return;
        setSelection((current) => {
            const baseIndex = current.key === videosKey ? current.index : 0;
            const nextIndex = (baseIndex + delta + videoCount) % videoCount;
            return { key: videosKey, index: nextIndex };
        });
    };

    const retry = () => {
        setRetryingError({ key: retryKey, error: activeError });
        void refetch().finally(() => {
            setRetryingError((current) => (current?.key === retryKey ? null : current));
        });
    };

    const switcher = videoCount > 1 ? { index: activeIndex, count: videoCount, step } : undefined;
    const siteFallbackTitle =
        target.kind === "page-videos" && target.tabUrl
            ? t("popup_siteVideo", [getSiteLabel(target.tabUrl)])
            : undefined;
    const fallbackHeader = activeVideo?.title
        ? { title: activeVideo.title }
        : siteFallbackTitle
          ? { title: siteFallbackTitle }
          : undefined;

    if (activeError !== null) {
        return {
            header: fallbackHeader,
            switcher,
            status: "error",
            error: activeError,
            isRetrying: isFetching,
            retry,
        };
    }

    if (isPending || !estimate) {
        return {
            header: fallbackHeader,
            switcher,
            status: "loading",
        };
    }

    return {
        header: formatEstimateHeader(estimate, { fallbackTitle: siteFallbackTitle }),
        switcher,
        status: "ready",
        estimate,
        currentQuality,
    };
}
