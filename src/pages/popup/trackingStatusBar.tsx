import useTrackingPolicy from "@hooks/useTrackingPolicy";
import { findMatchingExclusion, getSuggestedExclusionRule } from "@lib/trackingPolicy";
import { Pause, Play, ShieldCheck, ShieldOff } from "lucide-react";

import { t } from "@/i18n/t";

type Props = {
    tabUrl?: string;
};

export function TrackingStatusBar({ tabUrl }: Props) {
    const { query: policyQuery, updateMutation } = useTrackingPolicy();
    const policy = policyQuery.data;
    if (!policy) return null;

    const isPaused = !policy.trackingEnabled;
    const matchedRule = isPaused ? undefined : findMatchingExclusion(tabUrl, policy.excludedSites);
    const status = isPaused ? "paused" : matchedRule ? "excluded" : "track";
    const suggestedRule = status === "track" ? getSuggestedExclusionRule(tabUrl) : undefined;
    const siteActionRule = matchedRule ?? suggestedRule;
    const isPending = updateMutation.isPending;

    const containerClasses = isPaused
        ? "border-amber-500/25 bg-amber-500/10 text-amber-200"
        : matchedRule
          ? "border-white/12 bg-white/6 text-zinc-300"
          : "border-emerald-500/20 bg-emerald-500/8 text-emerald-300";
    const dotClasses = isPaused ? "bg-amber-400" : matchedRule ? "bg-zinc-400" : "bg-emerald-400";
    const statusText = isPaused
        ? t("popup_tracking_paused")
        : matchedRule
          ? t("popup_tracking_siteExcluded")
          : t("popup_tracking_active");
    const statusTitle = matchedRule
        ? t("popup_tracking_excludedRuleTitle", [matchedRule])
        : undefined;

    return (
        <div
            data-tracking-status={status}
            className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] transition-colors ${containerClasses}`}
        >
            <div className="flex min-w-0 items-center gap-1.5">
                <span
                    className={`size-1.5 shrink-0 rounded-full ${dotClasses}`}
                    aria-hidden="true"
                />
                <span className="truncate font-medium" title={statusTitle}>
                    {statusText}
                </span>
            </div>

            <div className="flex shrink-0 items-center gap-1">
                {siteActionRule && (
                    <button
                        type="button"
                        disabled={isPending}
                        aria-label={t(
                            matchedRule
                                ? "popup_tracking_includeSiteAria"
                                : "popup_tracking_excludeSiteAria",
                            [siteActionRule],
                        )}
                        title={t(
                            matchedRule
                                ? "popup_tracking_includeSiteAria"
                                : "popup_tracking_excludeSiteAria",
                            [siteActionRule],
                        )}
                        onClick={() => {
                            updateMutation.mutate({
                                excludedSites: matchedRule
                                    ? policy.excludedSites.filter((site) => site !== matchedRule)
                                    : [...policy.excludedSites, siteActionRule],
                            });
                        }}
                        className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md border border-white/12 bg-white/8 text-zinc-200 transition-colors hover:bg-white/15 disabled:pointer-events-none disabled:opacity-50"
                    >
                        {matchedRule ? (
                            <ShieldCheck className="size-3" aria-hidden="true" />
                        ) : (
                            <ShieldOff className="size-3" aria-hidden="true" />
                        )}
                    </button>
                )}

                <button
                    type="button"
                    disabled={isPending}
                    aria-label={t(
                        isPaused ? "popup_tracking_resumeAria" : "popup_tracking_pauseAria",
                    )}
                    onClick={() => {
                        updateMutation.mutate({ trackingEnabled: isPaused });
                    }}
                    className={`inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border px-2 text-[10.5px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 ${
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
        </div>
    );
}
