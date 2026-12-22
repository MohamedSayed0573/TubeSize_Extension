import ButtonLink from "@components/buttonLink";
import { DASHBOARD_ROUTES } from "@shared/extension/routes";
import { formatBytes } from "@shared/utils/format";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";

import { t } from "@/i18n/t";

type DashboardHeaderProps = {
    totalDataUsage: number;
} & ({ title: string; titleContent?: never } | { title?: never; titleContent: ReactNode });

export default function DashboardHeader({
    title,
    titleContent,
    totalDataUsage,
}: DashboardHeaderProps) {
    const formattedDataUsage = formatBytes(totalDataUsage);

    return (
        <div className="flex items-center border-b border-neutral-800 bg-neutral-900 px-4 py-3">
            <div className="flex items-center justify-start">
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

            <div className="flex min-w-0 flex-1 items-center justify-center px-3 font-mono text-lg font-bold text-stone-100">
                {titleContent ?? <h1 className="truncate">{title}</h1>}
            </div>

            <div className="flex items-center justify-end pe-4">
                <div className="flex flex-col items-center gap-1">
                    <span className="font-mono text-[0.65rem] font-semibold tracking-wider text-teal-400 uppercase">
                        {t("dashboard_totalDataUsed")}
                    </span>
                    <span className="font-mono text-lg font-bold text-stone-100">
                        {formattedDataUsage}
                    </span>
                </div>
            </div>
        </div>
    );
}
