import { PopupNoticeSlot } from "@components/popupNoticeSlot";
import { MonitorPlay } from "lucide-react";

import { t } from "@/i18n/t";

import Header from "./header";
import { PopupViewContainer } from "./popupViewContainer";

type Props = {
    tabUrl?: string;
    /** `offscreen` when the page mounts videos but none is in the viewport. */
    reason?: "offscreen";
};

export function NoVideoView({ tabUrl, reason }: Props) {
    const offscreen = reason === "offscreen";
    return (
        <>
            <PopupNoticeSlot canPromptForReview={false} />
            <Header />
            <PopupViewContainer tabUrl={tabUrl}>
                <div
                    data-popup-state="no-video"
                    data-popup-reason={reason}
                    className="flex flex-col items-center gap-1.5 px-1.5 pt-3 pb-1.5 text-center"
                >
                    <div
                        className="mb-0.5 flex size-8 items-center justify-center rounded-lg border border-white/10 bg-white/5"
                        aria-hidden="true"
                    >
                        <MonitorPlay className="size-3.5 shrink-0 text-zinc-300" />
                    </div>
                    <div className="text-[12.5px] font-semibold text-neutral-50">
                        {t(offscreen ? "popup_offscreenVideo_title" : "popup_noVideo_title")}
                    </div>
                    <p className="max-w-[202px] text-[11px] leading-relaxed text-zinc-400">
                        {t(offscreen ? "popup_offscreenVideo_body" : "popup_noVideo_body")}
                    </p>
                </div>
            </PopupViewContainer>
        </>
    );
}
