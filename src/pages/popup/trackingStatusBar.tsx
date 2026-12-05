import useTrackingPolicy from "@hooks/useTrackingPolicy";
import { Pause, Play } from "lucide-react";

import { t } from "@/i18n/t";

export function TrackingStatusBar() {
    const { query, updateMutation } = useTrackingPolicy();
    if (query.data === undefined) return null;

    const isPaused = !query.data;
    const isPending = updateMutation.isPending;

    return (
        <div
            data-tracking-status={isPaused ? "paused" : "track"}
            className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] transition-colors ${
                isPaused
                    ? "border-amber-500/25 bg-amber-500/10 text-amber-200"
                    : "border-emerald-500/20 bg-emerald-500/8 text-emerald-300"
            }`}
        >
            <div className="flex min-w-0 items-center gap-1.5">
                <span
                    className={`size-1.5 shrink-0 rounded-full ${isPaused ? "bg-amber-400" : "bg-emerald-400"}`}
                    aria-hidden="true"
                />
                <span className="truncate font-medium">
                    {t(isPaused ? "popup_tracking_paused" : "popup_tracking_active")}
                </span>
            </div>

            <button
                type="button"
                disabled={isPending}
                aria-label={t(isPaused ? "popup_tracking_resumeAria" : "popup_tracking_pauseAria")}
                onClick={() => updateMutation.mutate(isPaused)}
                className={`inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-2 text-[10.5px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 ${
                    isPaused
                        ? "border-amber-400/30 bg-amber-400/15 text-amber-100 hover:bg-amber-400/25"
                        : "border-white/12 bg-white/8 text-neutral-100 hover:bg-white/15"
                }`}
            >
                {isPaused ? (
                    <Play className="size-2.5 shrink-0" aria-hidden="true" />
                ) : (
                    <Pause className="size-2.5 shrink-0" aria-hidden="true" />
                )}
                <span>{t(isPaused ? "popup_tracking_resume" : "popup_tracking_pause")}</span>
            </button>
        </div>
    );
}
