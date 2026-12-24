import ButtonLink from "@components/buttonLink";
import { DASHBOARD_ROUTES } from "@shared/extension/routes";
import { formatBytes } from "@shared/utils/format";
import { cn } from "@shared/utils/utils";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";

import { t } from "@/i18n/t";

const TITLE_ON_OWN_ROW_WHEN_NARROW = {
    header: "max-xl:grid-cols-[auto_1fr] max-xl:gap-y-3",
    title: "max-xl:order-last max-xl:col-span-2",
};

type DashboardHeaderProps = {
    totalDataUsage: number;
    actions?: ReactNode;
} & ({ title: string; titleContent?: never } | { title?: never; titleContent: ReactNode });

export default function DashboardHeader({
    title,
    titleContent,
    totalDataUsage,
    actions,
}: DashboardHeaderProps) {
    const formattedDataUsage = formatBytes(totalDataUsage);

    return (
        <div
            className={cn(
                "grid grid-cols-[1fr_auto_1fr] items-center border-b border-neutral-800 bg-neutral-900 px-4 py-3",
                actions && TITLE_ON_OWN_ROW_WHEN_NARROW.header,
            )}
        >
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

            <div
                className={cn(
                    "flex min-w-0 flex-1 items-center justify-center px-3 font-mono text-lg font-bold text-stone-100",
                    actions && TITLE_ON_OWN_ROW_WHEN_NARROW.title,
                )}
            >
                {titleContent ?? <h1 className="truncate">{title}</h1>}
            </div>

            <div className="flex items-center justify-end gap-4 pe-4">
                {actions}
                {actions && <div aria-hidden className="h-9 w-px bg-neutral-800" />}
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
