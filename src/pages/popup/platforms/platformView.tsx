import type { MediaEstimate } from "@app-types/platforms.types";
import type { UseQueryResult } from "@tanstack/react-query";
import { SquarePlay } from "lucide-react";
import { type ReactNode, useState } from "react";

import Spinner from "@/components/spinner";
import { useMediaEstimate } from "@/hooks/useMediaEstimate";
import { t } from "@/i18n/t";

import Header from "../header";
import { PopupViewContainer } from "../popupViewContainer";
import FormatView from "./formatView";
import MediaEstimateErrorCard from "./mediaEstimateErrorCard";

type EstimateQueryViewProps = {
    retryKey: string;
    query: Pick<
        UseQueryResult<MediaEstimate>,
        "isPending" | "isError" | "isFetching" | "data" | "error" | "refetch"
    >;
    tabUrl?: string;
    currentQualityOverride?: number;
};

export function EstimateQueryView({
    retryKey,
    query,
    tabUrl,
    currentQualityOverride,
}: EstimateQueryViewProps) {
    const { isPending, isError, isFetching, data: estimate, error, refetch } = query;
    const [retryingError, setRetryingError] = useState<{
        key: string;
        error: unknown;
    } | null>(null);

    const activeError = isError
        ? error
        : isFetching && retryingError?.key === retryKey
          ? retryingError.error
          : null;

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
        content = (
            <FormatView estimate={estimate} currentQualityOverride={currentQualityOverride} />
        );
    }

    return (
        <>
            <Header estimate={headerEstimate} />
            <PopupViewContainer tabUrl={tabUrl}>{content}</PopupViewContainer>
        </>
    );
}

export function PlatformView({ tabUrl }: { tabUrl: string }) {
    const { query, isRunningVideo } = useMediaEstimate(tabUrl);

    if (!isRunningVideo) {
        return (
            <>
                <Header />
                <PopupViewContainer tabUrl={tabUrl}>
                    <div
                        data-popup-state="no-video"
                        className="flex flex-col items-center gap-1.5 px-1.5 pt-3 pb-1.5 text-center"
                    >
                        <div
                            className="mb-0.5 flex size-8 items-center justify-center rounded-lg border border-white/10 bg-white/5"
                            aria-hidden="true"
                        >
                            <SquarePlay className="size-3.5 shrink-0 text-zinc-300" />
                        </div>
                        <div className="text-[12.5px] font-semibold text-neutral-50">
                            {t("popup_noRunningVideo_title")}
                        </div>
                        <p className="max-w-[202px] text-[11px] leading-relaxed text-zinc-400">
                            {t("popup_noRunningVideo")}
                        </p>
                    </div>
                </PopupViewContainer>
            </>
        );
    }

    return <EstimateQueryView retryKey={tabUrl} query={query} tabUrl={tabUrl} />;
}
