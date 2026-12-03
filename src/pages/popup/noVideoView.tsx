import { MonitorPlay } from "lucide-react";

import { t } from "@/i18n/t";

import Header from "./header";
import { PopupViewContainer } from "./popupViewContainer";

function isTrackableHttpUrl(tabUrl: string | undefined): boolean {
    if (!tabUrl) return false;
    try {
        const { protocol } = new URL(tabUrl);
        return protocol === "http:" || protocol === "https:";
    } catch {
        return false;
    }
}

type Props = {
    tabUrl?: string;
};

export function NoVideoView({ tabUrl }: Props) {
    const showTrackingBadge = isTrackableHttpUrl(tabUrl);

    return (
        <>
            <Header />
            <PopupViewContainer tabUrl={tabUrl}>
                <div
                    data-popup-state="no-video"
                    className="flex flex-col items-center gap-1.5 px-1.5 pt-3 pb-1.5 text-center"
                >
                    <div
                        className="mb-0.5 flex size-8 items-center justify-center rounded-lg border border-white/10 bg-white/5"
                        aria-hidden="true"
                    >
                        <MonitorPlay className="size-3.5 shrink-0 text-zinc-300" />
                    </div>
                    <div className="text-[12.5px] font-semibold text-neutral-50">
                        {t("popup_noVideo_title")}
                    </div>
                    <p className="max-w-[202px] text-[11px] leading-relaxed text-zinc-400">
                        {t("popup_noVideo_body")}
                    </p>
                    {showTrackingBadge && (
                        <div className="mt-1.5 inline-flex items-center gap-1.5 rounded-full border border-emerald-500/20 bg-emerald-500/8 px-2.5 py-1 text-[10.5px] font-medium text-emerald-300">
                            <span
                                className="size-1.5 shrink-0 rounded-full bg-emerald-400"
                                aria-hidden="true"
                            />
                            <span>{t("popup_usageTrackingEnabled")}</span>
                        </div>
                    )}
                </div>
            </PopupViewContainer>
        </>
    );
}
