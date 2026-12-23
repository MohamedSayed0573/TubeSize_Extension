import { cn } from "@shared/utils/utils";

import { t } from "@/i18n/t";

export default function NoUsageData({ className }: { className?: string }) {
    return (
        <div
            className={cn(
                "border-dash-border-strong bg-dash-surface flex min-h-80 flex-1 items-center justify-center rounded-xl border border-dashed p-8",
                className,
            )}
        >
            <div className="flex max-w-sm flex-col items-center gap-2 text-center">
                <img className="mb-2 size-10 opacity-70" src="/icons/icon-32.png" alt="" />
                <span className="text-sm font-semibold text-zinc-100">
                    {t("dashboard_noUsage")}
                </span>
                <span className="text-xs/relaxed text-zinc-400">
                    {t("dashboard_startVisiting")}
                </span>
            </div>
        </div>
    );
}
