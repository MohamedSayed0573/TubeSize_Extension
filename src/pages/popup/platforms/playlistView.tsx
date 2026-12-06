import type { PlaylistEstimateSnapshot } from "@app-types/platforms.types";
import Spinner from "@components/spinner";
import { formatDisplaySizes } from "@lib/format";
import { projectPlaylistFormats } from "@lib/playlistEstimate";
import { ListVideo } from "lucide-react";

import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import usePopupIncludeAudio from "@/hooks/usePopupIncludeAudio";
import { t } from "@/i18n/t";

import SizeColumn from "./sizeColumn";

type Props = {
    snapshot: PlaylistEstimateSnapshot;
    onStart: () => void;
};

export default function PlaylistView({ snapshot, onStart }: Props) {
    const { query: includeAudioQuery, updateMutation: updateIncludeAudioMutation } =
        usePopupIncludeAudio();
    const { mutate: updateIncludeAudio, isPending: isUpdatingAudio } = updateIncludeAudioMutation;

    if (snapshot.status === "idle") {
        return (
            <div
                data-popup-playlist=""
                data-popup-playlist-state="idle"
                className="flex flex-col items-center gap-2.5 rounded-lg border border-white/10 bg-stone-800/80 px-4 py-5 text-center"
            >
                <ListVideo className="size-5 text-teal-400" aria-hidden="true" />
                <button
                    type="button"
                    onClick={onStart}
                    className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-teal-600"
                >
                    <span>{t("playlist_estimateButton")}</span>
                </button>
                <p className="text-[11px] text-zinc-400">{t("playlist_estimateHint")}</p>
            </div>
        );
    }

    if (includeAudioQuery.isPending) {
        return <Spinner />;
    }
    if (includeAudioQuery.isError) throw includeAudioQuery.error;

    const includeAudio = includeAudioQuery.data ?? true;
    const formats = projectPlaylistFormats(snapshot.formats, { includeAudio });
    const estimatedTotal = snapshot.counts.estimated;

    const notes: string[] = [];
    if (snapshot.counts.skipped > 0) {
        notes.push(t("playlist_skippedNote", [snapshot.counts.skipped]));
    }
    if (snapshot.counts.truncated) {
        notes.push(t("playlist_truncatedNote", [snapshot.counts.discovered]));
    }

    return (
        <div data-popup-playlist="" className="flex flex-col gap-1.5">
            {snapshot.hasAudio && (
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
                            disabled={isUpdatingAudio}
                            onCheckedChange={(checked) => updateIncludeAudio(checked)}
                        />
                    </Field>
                </FieldGroup>
            )}

            {formats.length > 0 ? (
                formats.map((format) => {
                    const qualityLabel =
                        format.resolution > 0 ? `${format.resolution}p` : t("common_video");
                    const isPartial = estimatedTotal > 0 && format.videoCount < estimatedTotal;

                    return (
                        <div
                            key={format.key}
                            className="flex items-center justify-between rounded-lg border border-teal-950 bg-stone-800 px-3 py-2.5 hover:border-teal-800"
                            dir="ltr"
                        >
                            <div className="flex flex-col items-start gap-0.5">
                                <span className="text-sm font-semibold text-white">
                                    {qualityLabel}
                                </span>
                                {isPartial && (
                                    <span
                                        dir="auto"
                                        className="rounded-full bg-white/10 px-1.5 py-0.5 text-[11px] leading-tight font-medium whitespace-nowrap text-zinc-300 tabular-nums"
                                    >
                                        {t("playlist_partialTier", [
                                            format.videoCount,
                                            estimatedTotal,
                                        ])}
                                    </span>
                                )}
                            </div>
                            <SizeColumn {...formatDisplaySizes(format)} />
                        </div>
                    );
                })
            ) : (
                <Spinner />
            )}

            {notes.length > 0 && (
                <p className="px-1 text-[11px] text-zinc-400">{notes.join(" · ")}</p>
            )}
        </div>
    );
}
