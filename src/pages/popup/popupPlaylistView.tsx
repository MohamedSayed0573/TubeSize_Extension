import type { PlaylistProgress } from "@app-types/types";
import { Progress } from "@base-ui/react/progress";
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

function PlaylistProgressBar({ progress }: { progress?: PlaylistProgress }) {
    return (
        <Progress.Root
            value={progress?.completed ?? null}
            max={progress?.total ?? 100}
            className="flex flex-col gap-2 px-2.5 pt-2 pb-2.5"
        >
            <div className="flex items-center justify-between gap-2">
                <Progress.Label className="text-zinc-100">
                    {t(progress ? "playlist_estimating" : "playlist_finding")}
                </Progress.Label>
                {progress && (
                    <span className="whitespace-nowrap tabular-nums" dir="ltr">
                        {progress.completed} / {progress.total}
                    </span>
                )}
            </div>
            <Progress.Track className="h-1 overflow-hidden rounded-full bg-white/14">
                <Progress.Indicator className="bg-dash-accent data-indeterminate:animate-progress-slide h-full rounded-full transition-[width] duration-300 ease-linear data-indeterminate:w-[30%] motion-reduce:transition-none motion-reduce:data-indeterminate:animate-none" />
            </Progress.Track>
        </Progress.Root>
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
                <PlaylistProgressBar progress={state.progress} />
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
