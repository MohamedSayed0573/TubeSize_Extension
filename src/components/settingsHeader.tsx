import { POPUP_ROUTES } from "@shared/extension/routes";
import { ArrowLeft } from "lucide-react";
import { Link } from "react-router";

import { t } from "@/i18n/t";

export default function SettingsHeader() {
    const back = t("settings_header_back");

    return (
        <header className="flex items-center gap-1.5 border-b border-b-white/8 bg-neutral-900 px-2 py-1.5">
            <Link
                to={POPUP_ROUTES.home}
                aria-label={back}
                title={back}
                className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-300 no-underline transition-colors outline-none hover:bg-white/10 hover:text-zinc-50 focus-visible:outline-2 focus-visible:outline-zinc-200 focus-visible:outline-solid"
            >
                <ArrowLeft size={18} aria-hidden="true" className="rtl:rotate-180" />
            </Link>
            <h1 className="text-[15px] font-semibold text-zinc-50">{t("settings_header_title")}</h1>
        </header>
    );
}
