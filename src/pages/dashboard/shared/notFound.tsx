import ButtonLink from "@components/buttonLink";
import { DASHBOARD_ROUTES } from "@shared/extension/routes";
import { ArrowLeft } from "lucide-react";

import { t } from "@/i18n/t";

export default function DashboardNotFound() {
    return (
        <div className="flex flex-1 items-center justify-center p-8">
            <div className="flex flex-col items-center gap-3">
                <span className="text-dash-accent font-mono text-5xl font-semibold">404</span>
                <span className="text-sm text-zinc-300">{t("dashboard_pageNotFound")}</span>
                <ButtonLink to={DASHBOARD_ROUTES.daily} variant={"outline"} size={"lg"}>
                    <ArrowLeft className="size-4 rtl:rotate-180" />
                    {t("common_backToDashboard")}
                </ButtonLink>
            </div>
        </div>
    );
}
