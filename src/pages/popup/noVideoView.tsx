import { PopupNoticeSlot } from "@components/popupNoticeSlot";
import type { NoVideoReason } from "@hooks/usePopupTarget";
import { ArrowDownUp, Lock, MonitorPlay } from "lucide-react";

import { t } from "@/i18n/t";

import Header from "./header";
import { PopupViewContainer } from "./popupViewContainer";

type Props = {
    tabUrl?: string;
    reason?: NoVideoReason;
};

const EMPTY_STATES = {
    "no-video": {
        Icon: MonitorPlay,
        title: () => t("popup_noVideo_title"),
        body: () => t("popup_noVideo_body"),
    },
    "offscreen-video": {
        Icon: ArrowDownUp,
        title: () => t("popup_offscreenVideo_title"),
        body: () => t("popup_offscreenVideo_body"),
    },
    "protected-video": {
        Icon: Lock,
        title: () => t("popup_protectedVideo_title"),
        body: () => t("popup_protectedVideo_body"),
    },
};

export function NoVideoView({ tabUrl, reason = "no-video" }: Props) {
    const { Icon, title, body } = EMPTY_STATES[reason];
    return (
        <>
            <PopupNoticeSlot canPromptForReview={false} />
            <Header />
            <PopupViewContainer tabUrl={tabUrl}>
                <div
                    data-popup-state={reason}
                    className="flex flex-col items-center gap-1.5 px-1.5 pt-3 pb-1.5 text-center"
                >
                    <div
                        className="mb-0.5 flex size-8 items-center justify-center rounded-lg border border-white/10 bg-white/5"
                        aria-hidden="true"
                    >
                        <Icon className="size-3.5 shrink-0 text-zinc-300" />
                    </div>
                    <div className="text-[12.5px] font-semibold text-neutral-50">{title()}</div>
                    <p className="max-w-[202px] text-[11px] leading-relaxed text-zinc-400">
                        {body()}
                    </p>
                </div>
            </PopupViewContainer>
        </>
    );
}
