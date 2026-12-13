import { getStoreListing } from "@shared/extension/storeListing";

import { t } from "@/i18n/t";

type Props = {
    compact?: boolean;
};

export function RateLink({ compact = false }: Props) {
    const store = getStoreListing();

    return (
        <a
            href={store.url}
            target="_blank"
            rel="noreferrer"
            aria-label={compact ? t("common_rateTubeSize") : undefined}
            className={`flex items-center gap-1.5 whitespace-nowrap text-zinc-500 no-underline transition-colors hover:text-zinc-400 ${compact ? "text-[11px]" : "text-xs"}`}
        >
            <img src={store.iconPath} width={14} height={14} alt={store.name} />
            {compact ? t("common_rateShort") : t("common_rateTubeSize")}
        </a>
    );
}
