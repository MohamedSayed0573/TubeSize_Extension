import { getStoreListing } from "@shared/extension/storeListing";

import { t } from "@/i18n/t";

export function RateLink() {
    const store = getStoreListing();

    return (
        <a
            href={store.url}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1.5 text-xs text-zinc-500 no-underline transition-colors hover:text-zinc-400"
        >
            <img src={store.iconPath} width={14} height={14} alt={store.name} />
            {t("common_rateTubeSize")}
        </a>
    );
}
