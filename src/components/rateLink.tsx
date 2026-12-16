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
            className={`flex min-h-6 items-center gap-1.5 rounded-md px-1 whitespace-nowrap text-zinc-400 no-underline transition-colors outline-none hover:text-zinc-200 focus-visible:outline-2 focus-visible:outline-zinc-200 focus-visible:outline-solid ${compact ? "text-[11px]" : "text-xs"}`}
        >
            <img src={store.iconPath} width={14} height={14} alt={store.name} />
            {compact ? t("common_rateShort") : t("common_rateTubeSize")}
        </a>
    );
}
