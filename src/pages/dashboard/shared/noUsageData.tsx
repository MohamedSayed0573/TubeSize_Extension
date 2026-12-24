import { t } from "@/i18n/t";

export default function NoUsageData({ message }: { message?: string }) {
    return (
        <div className="flex flex-1 items-center justify-center rounded-lg border border-white/8 bg-[#1d1d1d] p-8">
            <div className="flex w-full max-w-lg flex-col items-center gap-3 rounded-lg border border-dashed border-neutral-700 bg-neutral-900 px-10 py-8 font-mono text-teal-400">
                <img className="size-10 opacity-60" src="/icons/icon-32.png" alt="Dashboard Icon" />
                <span className="text-center text-base">{message ?? t("dashboard_noUsage")}</span>
                {!message && (
                    <span className="text-xs text-neutral-500">{t("dashboard_startVisiting")}</span>
                )}
            </div>
        </div>
    );
}
