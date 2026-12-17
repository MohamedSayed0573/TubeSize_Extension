import ButtonLink from "@components/buttonLink";
import DashboardBanner from "@pages/dashboard/overview/dashboardBanner";
import { DASHBOARD_ROUTES } from "@shared/extension/routes";
import { ArrowLeft } from "lucide-react";

import { t } from "@/i18n/t";

export default function DashboardNotFound() {
    return (
        <>
            <DashboardBanner />
            <div className="flex flex-1 items-center justify-center bg-neutral-950 p-8">
                <div className="flex flex-col items-center gap-3 font-mono">
                    <span className="text-5xl font-bold text-teal-400">404</span>
                    <span className="text-sm text-stone-200">{t("dashboard_pageNotFound")}</span>
                    <ButtonLink
                        to={DASHBOARD_ROUTES.daily}
                        variant={"outline"}
                        size={"lg"}
                        className="font-mono"
                    >
                        <ArrowLeft className="size-4 rtl:rotate-180" />
                        {t("common_backToDashboard")}
                    </ButtonLink>
                </div>
            </div>
        </>
    );
}
