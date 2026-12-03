import type { PlaylistEstimateSnapshot, PlaylistScope } from "@app-types/platforms.types";
import Spinner from "@components/spinner";
import { cn } from "@lib/utils";
import { AlertTriangle, CheckCircle2 } from "lucide-react";

import { t } from "@/i18n/t";

import FormatView from "./formatView";

type Props = {
    snapshot: PlaylistEstimateSnapshot;
    scope: PlaylistScope;
    onScopeChange: (scope: PlaylistScope) => void;
    onResume: () => void;
    isResuming: boolean;
    currentQuality?: number;
};

export default function PlaylistView({
    snapshot,
    scope,
    onScopeChange,
    onResume,
    isResuming,
    currentQuality,
}: Props) {
    const bucket = snapshot.buckets[scope];
    const allCount = snapshot.buckets.all.itemCount;
    const remainingCount = snapshot.buckets.remaining.itemCount;
    const doneCount = Math.min(
        snapshot.counts.discovered,
        snapshot.counts.estimated + snapshot.counts.skipped,
    );
    const progressPercent =
        snapshot.counts.discovered > 0
            ? Math.round((doneCount / snapshot.counts.discovered) * 100)
            : 0;
    const hasFallbacks = Object.keys(bucket.fallbackCounts).length > 0;

    const notes: string[] = [];
    if (snapshot.counts.skipped > 0) {
        notes.push(t("playlist_skippedNote", [snapshot.counts.skipped]));
    }
    if (snapshot.counts.truncated) {
        notes.push(t("playlist_truncatedNote", [snapshot.counts.discovered]));
    }
    if (hasFallbacks) {
        notes.push(t("playlist_fallbackNote"));
    }

    return (
        <div data-popup-playlist="" className="flex flex-col gap-1.5">
            <fieldset
                aria-label={t("playlist_label")}
                className="grid grid-cols-2 gap-1 rounded-lg border border-white/10 bg-white/5 p-1"
            >
                <button
                    type="button"
                    aria-pressed={scope === "all"}
                    onClick={() => onScopeChange("all")}
                    className={cn(
                        "cursor-pointer rounded-md px-2 py-1 text-xs font-medium transition-colors",
                        scope === "all"
                            ? "bg-teal-900/90 text-white"
                            : "text-zinc-400 hover:bg-white/10 hover:text-neutral-100",
                    )}
                >
                    {t("playlist_all", [allCount])}
                </button>
                <button
                    type="button"
                    aria-pressed={scope === "remaining"}
                    onClick={() => onScopeChange("remaining")}
                    className={cn(
                        "cursor-pointer rounded-md px-2 py-1 text-xs font-medium transition-colors",
                        scope === "remaining"
                            ? "bg-teal-900/90 text-white"
                            : "text-zinc-400 hover:bg-white/10 hover:text-neutral-100",
                    )}
                >
                    {t("playlist_remaining", [remainingCount])}
                </button>
            </fieldset>

            {snapshot.status === "running" && (
                <output className="flex flex-col gap-1 rounded-lg border border-teal-950 bg-stone-800/80 px-2.5 py-2">
                    <div className="flex items-center justify-between text-[11px] text-zinc-300">
                        <span>
                            {t("playlist_estimating", [doneCount, snapshot.counts.discovered])}
                        </span>
                        <span dir="ltr" className="tabular-nums">
                            {progressPercent}%
                        </span>
                    </div>
                    <div className="h-1 w-full overflow-hidden rounded-full bg-white/10">
                        <div
                            className="h-full rounded-full bg-teal-400 transition-all duration-300"
                            style={{ width: `${progressPercent}%` }}
                        />
                    </div>
                </output>
            )}

            {snapshot.status === "paused_rate_limited" && (
                <div
                    role="alert"
                    className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-950/40 px-2.5 py-2 text-[11px] text-amber-200"
                >
                    <span className="flex items-center gap-1.5">
                        <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                        <span>{t("playlist_rateLimited")}</span>
                    </span>
                    <button
                        type="button"
                        disabled={isResuming}
                        onClick={onResume}
                        className="shrink-0 cursor-pointer rounded-md border border-amber-400/40 bg-amber-500/20 px-2 py-1 font-semibold text-amber-100 transition-colors hover:bg-amber-500/30 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                        {t("playlist_resume")}
                    </button>
                </div>
            )}

            {scope === "remaining" && bucket.itemCount === 0 ? (
                <div
                    data-popup-playlist-state="all-watched"
                    className="flex flex-col items-center gap-2 rounded-lg border border-white/10 bg-stone-800/80 px-3 py-4 text-center"
                >
                    <CheckCircle2 className="size-5 text-teal-400" aria-hidden="true" />
                    <p className="text-xs text-zinc-200">{t("playlist_allWatched")}</p>
                    <button
                        type="button"
                        onClick={() => onScopeChange("all")}
                        className="cursor-pointer rounded-md border border-white/15 bg-white/10 px-3 py-1 text-xs font-medium text-neutral-100 transition-colors hover:bg-white/15"
                    >
                        {t("playlist_showAll")}
                    </button>
                </div>
            ) : bucket.estimate ? (
                <FormatView estimate={bucket.estimate} currentQuality={currentQuality} />
            ) : (
                <Spinner />
            )}

            {notes.length > 0 && (
                <p className="px-1 text-[11px] text-zinc-400">{notes.join(" · ")}</p>
            )}
        </div>
    );
}
