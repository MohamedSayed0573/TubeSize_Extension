import useSettings from "@hooks/useSettings";
import CONFIG from "@lib/constants";
import { evaluateTrackingPolicy, getSuggestedExclusionRule } from "@lib/trackingPolicy";
import { Pause, Play, ShieldCheck, ShieldOff } from "lucide-react";

import { t } from "@/i18n/t";

type Props = {
    tabUrl?: string;
};

export function TrackingStatusBar({ tabUrl }: Props) {
    const { query: settingsQuery, updateSettingsMutation } = useSettings();
    const settings = settingsQuery.data;
    if (!settings) return null;

    const decision = tabUrl
        ? evaluateTrackingPolicy(settings, tabUrl)
        : settings.trackingEnabled
          ? ({ status: "track" } as const)
          : ({ status: "paused" } as const);
    const suggestedRule = getSuggestedExclusionRule(tabUrl);
    const isPending = updateSettingsMutation.isPending;
    const canExcludeSuggested =
        decision.status === "track" &&
        suggestedRule !== undefined &&
        settings.excludedSites.length < CONFIG.MAX_EXCLUDED_SITES;

    let containerClasses = "border-emerald-500/20 bg-emerald-500/8 text-emerald-300";
    let dotClasses = "bg-emerald-400";
    let statusText = t("popup_tracking_active");
    let statusTitle: string | undefined;

    if (decision.status === "paused") {
        containerClasses = "border-amber-500/25 bg-amber-500/10 text-amber-200";
        dotClasses = "bg-amber-400";
        statusText = t("popup_tracking_paused");
    } else if (decision.status === "excluded") {
        containerClasses = "border-white/12 bg-white/6 text-zinc-300";
        dotClasses = "bg-zinc-400";
        if (decision.reason === "local_address") {
            statusText = t("popup_tracking_localExcluded");
        } else {
            statusText = t("popup_tracking_siteExcluded");
            statusTitle = t("popup_tracking_excludedRuleTitle", [decision.rule]);
        }
    }

    return (
        <div
            data-tracking-status={decision.status}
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
                {canExcludeSuggested && (
                    <button
                        type="button"
                        disabled={isPending}
                        aria-label={t("popup_tracking_excludeSiteAria", [suggestedRule])}
                        title={t("popup_tracking_excludeSiteAria", [suggestedRule])}
                        onClick={() => {
                            updateSettingsMutation.mutate({
                                excludedSites: [...settings.excludedSites, suggestedRule],
                            });
                        }}
                        className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md border border-white/12 bg-white/8 text-zinc-200 transition-colors hover:bg-white/15 disabled:pointer-events-none disabled:opacity-50"
                    >
                        <ShieldOff className="size-3" aria-hidden="true" />
                    </button>
                )}

                {decision.status === "excluded" && decision.reason === "excluded_site" && (
                    <button
                        type="button"
                        disabled={isPending}
                        aria-label={t("popup_tracking_includeSiteAria", [decision.rule])}
                        title={t("popup_tracking_includeSiteAria", [decision.rule])}
                        onClick={() => {
                            updateSettingsMutation.mutate({
                                excludedSites: settings.excludedSites.filter(
                                    (site) => site !== decision.rule,
                                ),
                            });
                        }}
                        className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md border border-white/12 bg-white/8 text-zinc-200 transition-colors hover:bg-white/15 disabled:pointer-events-none disabled:opacity-50"
                    >
                        <ShieldCheck className="size-3" aria-hidden="true" />
                    </button>
                )}

                {decision.status === "paused" ? (
                    <button
                        type="button"
                        disabled={isPending}
                        aria-label={t("popup_tracking_resumeAria")}
                        onClick={() => {
                            updateSettingsMutation.mutate({ trackingEnabled: true });
                        }}
                        className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-amber-400/30 bg-amber-400/15 px-2 text-[10.5px] font-medium text-amber-100 transition-colors hover:bg-amber-400/25 disabled:pointer-events-none disabled:opacity-50"
                    >
                        <Play className="size-2.5 shrink-0" aria-hidden="true" />
                        <span>{t("popup_tracking_resume")}</span>
                    </button>
                ) : (
                    <button
                        type="button"
                        disabled={isPending}
                        aria-label={t("popup_tracking_pauseAria")}
                        onClick={() => {
                            updateSettingsMutation.mutate({ trackingEnabled: false });
                        }}
                        className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-white/12 bg-white/8 px-2 text-[10.5px] font-medium text-neutral-100 transition-colors hover:bg-white/15 disabled:pointer-events-none disabled:opacity-50"
                    >
                        <Pause className="size-2.5 shrink-0" aria-hidden="true" />
                        <span>{t("popup_tracking_pause")}</span>
                    </button>
                )}
            </div>
        </div>
    );
}
