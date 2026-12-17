import { RateLink } from "@components/rateLink";
import { DASHBOARD_ROUTES } from "@shared/extension/routes";
import { Link } from "react-router";

import { t } from "@/i18n/t";

const EXTERNAL_LINK_CLASS =
    "flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-zinc-400 no-underline transition-colors hover:bg-white/5 hover:text-zinc-200 focus-visible:outline-2 focus-visible:outline-dash-accent/60";

export default function DashboardBanner() {
    return (
        <header className="border-dash-border bg-dash-bg/85 sticky top-0 z-20 border-b backdrop-blur">
            <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between gap-3 px-6">
                <Link
                    to={DASHBOARD_ROUTES.daily}
                    className="focus-visible:outline-dash-accent/60 flex min-w-0 items-center gap-2.5 rounded-md text-zinc-100 focus-visible:outline-2"
                >
                    <img className="size-6 shrink-0" src="/icons/icon-32.png" alt="" />
                    <span className="truncate text-sm font-semibold tracking-tight">
                        {t("dashboard_title")}
                    </span>
                </Link>
                <nav className="flex items-center gap-1">
                    <a
                        href="https://github.com/MohamedSayed0573/TubeSize_Extension"
                        target="_blank"
                        rel="noreferrer"
                        className={EXTERNAL_LINK_CLASS}
                    >
                        <img
                            src="icons/github.svg"
                            width={14}
                            height={14}
                            alt={t("common_githubAlt")}
                        />
                        GitHub
                    </a>
                    <a
                        href="https://ko-fi.com/mohamedsayed253"
                        target="_blank"
                        rel="noreferrer"
                        className={EXTERNAL_LINK_CLASS}
                    >
                        <img
                            src="icons/support.svg"
                            width={14}
                            height={14}
                            alt={t("common_supportAlt")}
                        />
                        {t("common_support")}
                    </a>
                    <div className="rounded-md px-2 py-1 hover:bg-white/5">
                        <RateLink />
                    </div>
                </nav>
            </div>
        </header>
    );
}
