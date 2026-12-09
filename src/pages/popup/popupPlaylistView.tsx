import Spinner from "@components/spinner";
import { usePopupPlaylist } from "@hooks/usePopupPlaylist";
import type { PopupTarget } from "@hooks/usePopupTarget";
import { formatDisplaySizes } from "@lib/format";
import { projectPlaylistSummary } from "@lib/mediaEstimate";
import { ListVideo } from "lucide-react";
import type { ReactNode } from "react";

import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { t } from "@/i18n/t";

import Header from "./header";
import MediaEstimateErrorCard from "./platforms/mediaEstimateErrorCard";
import SizeColumn from "./platforms/sizeColumn";
import { PopupViewContainer } from "./popupViewContainer";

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
        content = <Spinner />;
    } else if (state.status === "idle") {
        content = (
            <div
                data-popup-playlist=""
                data-popup-playlist-state="idle"
                className="flex flex-col items-center gap-2.5 rounded-lg border border-white/10 bg-stone-800/80 px-4 py-5 text-center"
            >
                <ListVideo className="size-5 text-teal-400" aria-hidden="true" />
                <button
                    type="button"
                    onClick={state.start}
                    className="inline-flex cursor-pointer items-center justify-center rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-teal-600"
                >
                    {t("playlist_estimateButton")}
                </button>
                <p className="text-[11px] text-zinc-400">{t("playlist_estimateHint")}</p>
            </div>
        );
    } else {
        const { formats, noteText } = projectPlaylistSummary(state.estimate, {
            includeAudio: state.includeAudio,
        });

        content = (
            <div data-popup-playlist="" className="flex flex-col gap-1.5">
                {state.estimate.hasAudio && (
                    <FieldGroup className="rounded-lg border border-teal-950 bg-stone-800 px-3 py-1.5">
                        <Field orientation="horizontal">
                            <FieldLabel
                                htmlFor="includeAudioToggle"
                                className="cursor-pointer text-xs font-medium text-zinc-400"
                            >
                                {t("popup_includeAudio")}
                            </FieldLabel>
                            <Switch
                                id="includeAudioToggle"
                                size="sm"
                                className="cursor-pointer"
                                checked={state.includeAudio}
                                disabled={state.isUpdatingAudio}
                                onCheckedChange={state.setIncludeAudio}
                            />
                        </Field>
                    </FieldGroup>
                )}

                {formats.map((f) => (
                    <div
                        key={f.key}
                        className="flex items-center justify-between rounded-lg border border-teal-950 bg-stone-800 px-3 py-2.5 hover:border-teal-800"
                        dir="ltr"
                    >
                        <div className="flex flex-col items-start gap-0.5">
                            <span className="text-sm font-semibold text-white">
                                {f.resolutionLabel}
                            </span>
                            {f.partialLabel && (
                                <span
                                    dir="auto"
                                    className="rounded-full bg-white/10 px-1.5 py-0.5 text-[11px] leading-tight font-medium whitespace-nowrap text-zinc-300 tabular-nums"
                                >
                                    {f.partialLabel}
                                </span>
                            )}
                        </div>
                        <SizeColumn {...formatDisplaySizes(f)} />
                    </div>
                ))}

                {noteText && <p className="px-1 text-[11px] text-zinc-400">{noteText}</p>}
            </div>
        );
    }

    return (
        <>
            <Header header={state.header} />
            <PopupViewContainer tabUrl={target.tabUrl}>{content}</PopupViewContainer>
        </>
    );
}
