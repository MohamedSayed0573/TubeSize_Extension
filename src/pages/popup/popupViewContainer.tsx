import type { Origin } from "@app-types/types";
import { AppFooter } from "@components/appFooter";
import { useTodayUsageSummary } from "@hooks/useUsage";
import { getSiteKey, getSiteLabel, toOrigin } from "@shared/domain/domain";
import { getTotalBytes } from "@shared/domain/traffic";
import { buildRangePath, buildSitePath } from "@shared/extension/routes";

import { t } from "@/i18n/t";

import PopupUsage from "./popupUsage";
import { TrackingStatusBar } from "./trackingStatusBar";

function getTabOrigin(tabUrl: string | undefined): Origin | undefined {
    if (!tabUrl) return;

    try {
        const url = new URL(tabUrl);
        return url.protocol === "http:" || url.protocol === "https:"
            ? toOrigin(url.origin)
            : undefined;
    } catch {
        return;
    }
}

type Props = {
    children: React.ReactNode;
    tabUrl?: string;
};

export function PopupViewContainer({ children, tabUrl }: Props) {
    const origin = getTabOrigin(tabUrl);
    const siteKey = origin ? getSiteKey(origin) : undefined;

    const { data: todayUsage } = useTodayUsageSummary(siteKey);
    // The site's traffic is part of the total.
    const hasUsageCards = todayUsage !== undefined && getTotalBytes(todayUsage.total) > 0;

    return (
        <div className="flex flex-col gap-2 px-3 py-2 text-xs text-zinc-400">
            <section className="flex flex-col divide-y divide-white/6 overflow-hidden rounded-lg border border-white/8 bg-white/3">
                <TrackingStatusBar />
                {hasUsageCards && (
                    <>
                        <PopupUsage
                            text={t("popup_totalUsageToday")}
                            traffic={todayUsage.total}
                            navigateTo={{ page: "dashboard", path: buildRangePath("today") }}
                            variant="todayUsage"
                        />

                        {origin && siteKey && (
                            <PopupUsage
                                text={t("popup_siteUsage", [getSiteLabel(origin)])}
                                traffic={todayUsage.site}
                                navigateTo={{ page: "dashboard", path: buildSitePath(siteKey) }}
                                variant="siteUsage"
                                origin={origin}
                            />
                        )}
                    </>
                )}
            </section>

            {children}

            <AppFooter compact />
        </div>
    );
}
