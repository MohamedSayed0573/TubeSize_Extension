import { PopupNoticeSlot } from "@components/popupNoticeSlot";
import Spinner from "@components/spinner";
import { usePopupPlaylist } from "@hooks/usePopupPlaylist";
import type { PopupTarget } from "@hooks/usePopupTarget";
import { projectPlaylistSummary } from "@shared/domain/mediaEstimate";
import { formatDisplaySizes } from "@shared/utils/format";
import type { ReactNode } from "react";

import { t, tPlural } from "@/i18n/t";

import Header from "./header";
import { IncludeAudioToggle } from "./platforms/includeAudioToggle";
import MediaEstimateErrorCard from "./platforms/mediaEstimateErrorCard";
import { PopupViewContainer } from "./popupViewContainer";

function PlaylistPanel({
    state,
    detail,
    children,
}: {
    state?: "idle";
    detail?: string;
    children: ReactNode;
}) {
    return (
        <section
            data-popup-playlist=""
            data-popup-playlist-state={state}
            aria-label={t("playlist_summaryTitle")}
            className="flex flex-col gap-2 rounded-xl border border-white/8 bg-stone-900 p-2"
        >
            <div className="flex items-center justify-between gap-2 px-0.5">
                <span className="text-[13px] font-semibold text-white">
                    {t("playlist_summaryTitle")}
                </span>
                {detail && <span className="text-[11px]">{detail}</span>}
            </div>
            {children}
        </section>
    );
}

export function PopupPlaylistView({
    target,
}: {
    target: Extract<PopupTarget, { kind: "youtube-playlist" }>;
}) {
    const state = usePopupPlaylist(target);

    let content: ReactNode;
    if (state.status === "error") {
        content = (
            <MediaEstimateErrorCard
                error={state.error}
                isRetrying={state.isRetrying}
                onRetry={state.retry}
            />
        );
    } else if (state.status === "loading") {
        content = state.isEstimating ? (
            <PlaylistPanel>
                <div className="flex items-center gap-2 rounded-lg border border-teal-950 bg-stone-800 p-2 text-zinc-100">
                    <span
                        className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-white/15 border-t-teal-400"
                        aria-hidden="true"
                    />
                    {t("playlist_estimating")}
                </div>
            </PlaylistPanel>
        ) : (
            <Spinner />
        );
    } else if (state.status === "idle") {
        content = (
            <PlaylistPanel state="idle">
                <button
                    type="button"
                    onClick={state.start}
                    className="w-full cursor-pointer rounded-lg bg-teal-700 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-teal-600"
                >
                    {t("playlist_estimateButton")}
                </button>
                <p className="text-center text-[11px]">{t("playlist_estimateHint")}</p>
            </PlaylistPanel>
        );
    } else {
        const { formats, noteText } = projectPlaylistSummary(state.estimate, {
            includeAudio: state.includeAudio,
        });
        const videoCount = state.estimate.counts.estimated;

        content = (
            <>
                {state.showAudioToggle && (
                    <IncludeAudioToggle
                        checked={state.includeAudio}
                        disabled={state.isUpdatingAudio}
                        onCheckedChange={state.setIncludeAudio}
                    />
                )}
                <PlaylistPanel detail={tPlural("dashboard_videosCount", videoCount, [videoCount])}>
                    <div className="flex flex-col gap-1.5">
                        {formats.map((f) => (
                            <div
                                key={f.key}
                                className="flex items-center justify-between gap-1.5 rounded-lg border border-teal-950 bg-stone-800 px-2 py-1.5 font-semibold tabular-nums"
                                dir="ltr"
                            >
                                <div className="flex min-w-0 flex-wrap items-center gap-x-1.5">
                                    <span className="text-[13px] text-white">
                                        {f.resolutionLabel}
                                    </span>
                                    {f.partialLabel && (
                                        <span
                                            dir="auto"
                                            className="text-[11px] font-normal whitespace-nowrap"
                                        >
                                            {f.partialLabel}
                                        </span>
                                    )}
                                </div>
                                <span className="text-[13px] whitespace-nowrap text-teal-300">
                                    {formatDisplaySizes(f).primary}
                                </span>
                            </div>
                        ))}
                    </div>
                    {noteText && <p className="px-0.5 text-[11px]">{noteText}</p>}
                </PlaylistPanel>
            </>
        );
    }

    return (
        <>
            <PopupNoticeSlot canPromptForReview={state.status === "ready"} />
            <Header header={state.header} />
            <PopupViewContainer tabUrl={target.tabUrl}>{content}</PopupViewContainer>
        </>
    );
}
