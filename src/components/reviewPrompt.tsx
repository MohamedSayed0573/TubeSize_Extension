import { getStoreListing } from "@shared/extension/storeListing";
import { ExternalLink, X } from "lucide-react";

import { t } from "@/i18n/t";

type Props = {
    onRate: () => void;
    onRemindLater: () => void;
    onDismiss: () => void;
};

export default function ReviewPrompt({ onRate, onRemindLater, onDismiss }: Props) {
    const store = getStoreListing();

    return (
        <output className="flex items-start gap-2 border-b-2 border-white/8 bg-blue-400/12 px-3 py-2 text-xs">
            <span
                aria-hidden="true"
                className="mt-px size-3.5 shrink-0 bg-sky-300"
                style={{
                    maskImage: `url(${store.iconPath})`,
                    maskRepeat: "no-repeat",
                    maskSize: "contain",
                    maskPosition: "center",
                    WebkitMaskImage: `url(${store.iconPath})`,
                    WebkitMaskRepeat: "no-repeat",
                    WebkitMaskSize: "contain",
                    WebkitMaskPosition: "center",
                }}
            />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="font-medium text-sky-200">{t("popup_reviewPromptTitle")}</span>
                <p className="text-[11px] leading-snug text-zinc-300">
                    {t("popup_reviewPromptBody", [store.name])}
                </p>
                <div className="flex items-center justify-between gap-2 pt-0.5 text-[11.5px] whitespace-nowrap">
                    <a
                        href={store.url}
                        target="_blank"
                        rel="noreferrer"
                        onClick={onRate}
                        className="inline-flex items-center gap-1 font-medium text-sky-400 underline-offset-2 transition-colors hover:text-sky-300 hover:underline"
                    >
                        {t("common_rateTubeSize")}
                        <ExternalLink className="size-3 opacity-70" aria-hidden="true" />
                    </a>
                    <button
                        type="button"
                        onClick={onRemindLater}
                        className="cursor-pointer text-zinc-400 transition-colors hover:text-zinc-200"
                    >
                        {t("popup_reviewPromptLater")}
                    </button>
                </div>
            </div>
            <button
                type="button"
                onClick={onDismiss}
                aria-label={t("popup_reviewPromptDismiss")}
                className="ms-auto -me-0.5 shrink-0 cursor-pointer rounded-sm p-0.5 text-zinc-400 transition-colors hover:bg-white/8 hover:text-zinc-200"
            >
                <X className="size-3.5" aria-hidden="true" />
            </button>
        </output>
    );
}
