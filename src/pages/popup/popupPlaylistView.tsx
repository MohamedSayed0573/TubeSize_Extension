import Spinner from "@components/spinner";
import type { PopupTarget } from "@hooks/usePopupTarget";
import { formatDisplaySizes } from "@lib/format";
import { projectPlaylistFormats, requestPlaylistEstimate } from "@lib/playlistEstimate";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ListVideo } from "lucide-react";
import type { ReactNode } from "react";

import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import usePopupPrefs from "@/hooks/usePopupPrefs";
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
    const queryClient = useQueryClient();
    const queryKey = ["playlistEstimate", target.tabUrl] as const;
    const query = useQuery({
        queryKey,
        queryFn: () => requestPlaylistEstimate(target.tabUrl, { intent: "peek" }),
        staleTime: 0,
        retry: false,
        refetchOnReconnect: true,
    });
    const start = useMutation({
        mutationFn: () => requestPlaylistEstimate(target.tabUrl, { intent: "start" }),
        onSuccess: (est) => queryClient.setQueryData(queryKey, est),
    });
    const { query: popupPrefsQuery, updateMutation } = usePopupPrefs();

    const activeError = start.isError ? start.error : query.isError ? query.error : null;
    const estimate = query.data ?? null;

    let content: ReactNode;
    if (activeError !== null) {
        content = (
            <MediaEstimateErrorCard
                error={activeError}
                isRetrying={start.isPending || query.isFetching}
                onRetry={() => {
                    start.reset();
                    start.mutate();
                }}
            />
        );
    } else if (query.isPending || start.isPending || (estimate && popupPrefsQuery.isPending)) {
        content = <Spinner />;
    } else if (!estimate) {
        content = (
            <div
                data-popup-playlist=""
                data-popup-playlist-state="idle"
                className="flex flex-col items-center gap-2.5 rounded-lg border border-white/10 bg-stone-800/80 px-4 py-5 text-center"
            >
                <ListVideo className="size-5 text-teal-400" aria-hidden="true" />
                <button
                    type="button"
                    onClick={() => start.mutate()}
                    className="inline-flex cursor-pointer items-center justify-center rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-teal-600"
                >
                    {t("playlist_estimateButton")}
                </button>
                <p className="text-[11px] text-zinc-400">{t("playlist_estimateHint")}</p>
            </div>
        );
    } else {
        if (popupPrefsQuery.isError) throw popupPrefsQuery.error;
        const includeAudio = popupPrefsQuery.data?.includeAudio ?? true;
        const formats = projectPlaylistFormats(estimate.formats, { includeAudio });
        const total = estimate.counts.estimated;
        const notes = [
            estimate.counts.skipped > 0 && t("playlist_skippedNote", [estimate.counts.skipped]),
            estimate.counts.truncated && t("playlist_truncatedNote", [estimate.counts.discovered]),
        ].filter(Boolean);

        content = (
            <div data-popup-playlist="" className="flex flex-col gap-1.5">
                {estimate.hasAudio && (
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
                                checked={includeAudio}
                                disabled={updateMutation.isPending}
                                onCheckedChange={(checked) =>
                                    updateMutation.mutate({ includeAudio: checked })
                                }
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
                                {f.resolution > 0 ? `${f.resolution}p` : t("common_video")}
                            </span>
                            {total > 0 && f.videoCount < total && (
                                <span
                                    dir="auto"
                                    className="rounded-full bg-white/10 px-1.5 py-0.5 text-[11px] leading-tight font-medium whitespace-nowrap text-zinc-300 tabular-nums"
                                >
                                    {t("playlist_partialTier", [f.videoCount, total])}
                                </span>
                            )}
                        </div>
                        <SizeColumn {...formatDisplaySizes(f)} />
                    </div>
                ))}

                {notes.length > 0 && (
                    <p className="px-1 text-[11px] text-zinc-400">{notes.join(" · ")}</p>
                )}
            </div>
        );
    }

    return (
        <>
            <Header
                fallbackTitle={estimate?.title || t("playlist_label")}
                durationSeconds={activeError === null ? estimate?.durationSeconds : undefined}
            />
            <PopupViewContainer tabUrl={target.tabUrl}>{content}</PopupViewContainer>
        </>
    );
}
