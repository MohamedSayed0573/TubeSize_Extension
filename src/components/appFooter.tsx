import { RateLink } from "@components/rateLink";

import { t } from "@/i18n/t";

type Props = {
    compact?: boolean;
};

export function AppFooter({ compact = false }: Props) {
    return (
        <div
            className={
                compact
                    ? "flex flex-wrap items-center justify-around gap-x-3 gap-y-1.5 border-t border-white/8 px-3 pt-2 pb-1"
                    : "flex flex-wrap items-center justify-around gap-x-3 gap-y-1.5 p-3"
            }
        >
            <a
                href="https://github.com/MohamedSayed0573/TubeSize_Extension"
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1.5 text-xs text-zinc-500 no-underline transition-colors hover:text-zinc-400"
            >
                <img src="icons/github.svg" width={14} height={14} alt={t("common_githubAlt")} />
                GitHub
            </a>
            <a
                href="https://ko-fi.com/mohamedsayed253"
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1.5 text-xs text-zinc-500 no-underline transition-colors hover:text-zinc-400"
            >
                <img src="icons/support.svg" width={14} height={14} alt={t("common_supportAlt")} />
                {t("common_support")}
            </a>
            <RateLink />
        </div>
    );
}
