import { type EstimablePopupTarget, usePopupEstimate } from "@hooks/usePopupEstimate";
import { ChevronLeft, ChevronRight } from "lucide-react";

import Spinner from "@/components/spinner";
import { t } from "@/i18n/t";

import Header from "./header";
import FormatView from "./platforms/formatView";
import MediaEstimateErrorCard from "./platforms/mediaEstimateErrorCard";
import { PopupViewContainer } from "./popupViewContainer";

type Props = {
    target: EstimablePopupTarget;
};

export function PopupEstimateView({ target }: Props) {
    const { header, switcher, status, estimate, currentQuality, error, isRetrying, retry } =
        usePopupEstimate(target);

    return (
        <>
            <Header header={header} />
            <PopupViewContainer tabUrl={target.tabUrl}>
                {switcher && (
                    <nav
                        aria-label={t("popup_videoSwitcher_label")}
                        data-popup-switcher=""
                        className="flex items-center justify-between rounded-lg border border-white/10 bg-white/5 px-1.5 py-1"
                    >
                        <button
                            type="button"
                            aria-label={t("popup_videoSwitcher_previous")}
                            onClick={() => switcher.step(-1)}
                            className="flex size-6 cursor-pointer items-center justify-center rounded-md border border-white/10 bg-white/5 text-neutral-100 transition-colors hover:border-white/20 hover:bg-white/15"
                        >
                            <ChevronLeft className="size-3.5 rtl:rotate-180" aria-hidden="true" />
                        </button>
                        <span
                            dir="ltr"
                            className="text-[11px] font-medium text-neutral-200 tabular-nums"
                        >
                            {switcher.index + 1} / {switcher.count}
                        </span>
                        <button
                            type="button"
                            aria-label={t("popup_videoSwitcher_next")}
                            onClick={() => switcher.step(1)}
                            className="flex size-6 cursor-pointer items-center justify-center rounded-md border border-white/10 bg-white/5 text-neutral-100 transition-colors hover:border-white/20 hover:bg-white/15"
                        >
                            <ChevronRight className="size-3.5 rtl:rotate-180" aria-hidden="true" />
                        </button>
                    </nav>
                )}
                {status === "error" ? (
                    <MediaEstimateErrorCard error={error} isRetrying={isRetrying} onRetry={retry} />
                ) : status === "ready" && estimate ? (
                    <FormatView estimate={estimate} currentQuality={currentQuality} />
                ) : (
                    <Spinner />
                )}
            </PopupViewContainer>
        </>
    );
}
