import type { Origin } from "@app-types/types";
import { AppFooter } from "@components/appFooter";
import { useTodayUsageSummary } from "@hooks/useUsage";
import { getSiteKey, getSiteLabel, toOrigin } from "@shared/domain/domain";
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
    const hasUsageCards = Boolean(
        todayUsage?.totalBytes || (origin && siteKey && todayUsage?.siteBytes),
    );

    return (
        <div className="flex flex-col gap-2 px-3 py-2 text-xs text-zinc-400">
            <section className="flex flex-col divide-y divide-white/6 overflow-hidden rounded-lg border border-white/8 bg-white/3">
                <TrackingStatusBar />
                {hasUsageCards && (
                    <>
                        <PopupUsage
                            text={t("popup_totalUsageToday")}
                            usage={todayUsage?.totalBytes}
                            uploadedBytes={todayUsage?.uploadedBytes}
                            navigateTo={{ page: "dashboard", path: buildRangePath("today") }}
                            variant="todayUsage"
                        />

                        {origin && siteKey && (
                            <PopupUsage
                                text={t("popup_siteUsage", [getSiteLabel(origin)])}
                                usage={todayUsage?.siteBytes}
                                uploadedBytes={todayUsage?.siteUploadedBytes}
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
