import useTrackingPolicy from "@hooks/useTrackingPolicy";
import { cn } from "@shared/utils/utils";
import { Pause, Play } from "lucide-react";

import { t } from "@/i18n/t";

/** Header row of the usage panel: tracking state + pause/resume. */
export function TrackingStatusBar() {
    const { query, updateMutation } = useTrackingPolicy();
    if (query.data === undefined) return null;

    const isPaused = !query.data;
    const isPending = updateMutation.isPending;

    return (
        <div
            data-tracking-status={isPaused ? "paused" : "track"}
            className={cn(
                "flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px] transition-colors",
                isPaused ? "bg-amber-500/12 text-amber-200" : "text-zinc-400",
            )}
        >
            <div className="flex min-w-0 items-center gap-1.5">
                <span
                    className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        isPaused ? "bg-amber-400" : "bg-emerald-400",
                    )}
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
                className={cn(
                    "inline-flex h-5.5 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[10.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-white/40 disabled:pointer-events-none disabled:opacity-50",
                    isPaused
                        ? "bg-amber-400/20 text-amber-100 hover:bg-amber-400/30"
                        : "text-zinc-400 hover:bg-white/8 hover:text-zinc-100",
                )}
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
