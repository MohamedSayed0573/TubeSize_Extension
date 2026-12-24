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
import { SizeValue } from "./sizeValue";

function PlaylistPanel({ state, children }: { state?: "idle"; children: ReactNode }) {
    return (
        <section
            data-popup-playlist=""
            data-popup-playlist-state={state}
            aria-label={t("playlist_summaryTitle")}
            className="flex flex-col divide-y divide-white/6 overflow-hidden rounded-lg border border-white/8 bg-white/3"
        >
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
                <div className="flex items-center gap-2 px-2.5 py-2 text-zinc-100">
                    <span
                        className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-white/15 border-t-zinc-300"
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
                <div className="flex items-center justify-between gap-2 py-1.5 ps-2.5 pe-1.5">
                    <span className="text-[13px] font-semibold text-white">
                        {t("playlist_summaryTitle")}
                    </span>
                    <button
                        type="button"
                        aria-label={t("playlist_estimateButton")}
                        onClick={state.start}
                        className="h-6.5 cursor-pointer rounded-md bg-white/12 px-2.5 text-xs font-semibold text-white transition-colors hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-white/40"
                    >
                        {t("playlist_estimateButtonShort")}
                    </button>
                </div>
            </PlaylistPanel>
        );
    } else {
        const { formats, noteText } = projectPlaylistSummary(state.estimate, {
            includeAudio: state.includeAudio,
        });
        const videoCount = state.estimate.counts.estimated;

        content = (
            <PlaylistPanel>
                <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px]">
                    <span>{t("playlist_summaryTitle")}</span>
                    <span>{tPlural("dashboard_videosCount", videoCount, [videoCount])}</span>
                </div>
                {state.showAudioToggle && (
                    <div>
                        <IncludeAudioToggle
                            className="rounded-none border-0 bg-transparent px-2.5"
                            checked={state.includeAudio}
                            disabled={state.isUpdatingAudio}
                            onCheckedChange={state.setIncludeAudio}
                        />
                    </div>
                )}
                {formats.map((f) => (
                    <div
                        key={f.key}
                        className="flex items-center justify-between gap-1.5 px-2.5 py-1.5"
                        dir="ltr"
                    >
                        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 tabular-nums">
                            <span className="text-[13px] text-white">{f.resolutionLabel}</span>
                            {f.partialLabel && (
                                <span dir="auto" className="text-[11px] whitespace-nowrap">
                                    {f.partialLabel}
                                </span>
                            )}
                        </div>
                        <SizeValue size={formatDisplaySizes(f).primary} />
                    </div>
                ))}
                {noteText && <p className="px-2.5 py-1.5 text-[11px]">{noteText}</p>}
            </PlaylistPanel>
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
