import { RateLink } from "@components/rateLink";
import { DASHBOARD_ROUTES } from "@shared/extension/routes";
import { Link } from "react-router";

import { t } from "@/i18n/t";

export default function DashboardBanner() {
    return (
        <div className="flex items-center justify-between gap-3 border-b border-neutral-800 bg-neutral-900 px-4 py-1 text-gray-300">
            <Link
                to={DASHBOARD_ROUTES.daily}
                className="flex items-center gap-1.5 rounded-md font-mono text-sm font-bold tracking-wide transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-teal-400/60"
            >
                <img className="size-6" src="/icons/icon-32.png" alt="" />
                {t("dashboard_title")}
            </Link>
            <div className="flex items-center justify-center gap-3 p-3">
                <div>
                    <a
                        href="https://github.com/MohamedSayed0573/TubeSize_Extension"
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-2 text-xs text-zinc-500 no-underline transition-colors hover:text-zinc-400"
                    >
                        <img
                            src="icons/github.svg"
                            width={14}
                            height={14}
                            alt={t("common_githubAlt")}
                        />
                        GitHub
                    </a>
                </div>
                <div>
                    <a
                        href="https://ko-fi.com/mohamedsayed253"
                        target="_blank"
                        rel="noreferrer"
                        className="flex gap-2 text-xs text-zinc-500 no-underline transition-colors hover:text-zinc-400"
                    >
                        <img
                            src="icons/support.svg"
                            width={14}
                            height={14}
                            alt={t("common_supportAlt")}
                        />
                        {t("common_support")}
                    </a>
                </div>
                <div>
                    <RateLink />
                </div>
            </div>
        </div>
    );
}
