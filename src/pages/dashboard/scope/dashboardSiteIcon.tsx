import type { Origin } from "@app-types/types";
import SiteIcon from "@components/siteIcon";
import { isFirefox } from "@shared/extension/browser";
import { cn } from "@shared/utils/utils";
import { Globe } from "lucide-react";

import { t } from "@/i18n/t";

export default function DashboardSiteIcon({
    origin,
    size = "sm",
}: {
    origin: Origin | undefined;
    size?: "sm" | "md";
}) {
    return (
        <span
            className={cn(
                "bg-dash-bg ring-dash-border flex shrink-0 items-center justify-center ring-1",
                size === "sm" ? "size-6 rounded-md p-1" : "size-12 rounded-lg p-3",
            )}
        >
            {/* On Firefox an icon needs a request to the site, which PRIVACY.md rules out here. */}
            {isFirefox() ? (
                <Globe className="size-full rounded-sm text-zinc-400" />
            ) : (
                <SiteIcon
                    origin={origin}
                    className="size-full rounded-sm text-zinc-400"
                    alt={t("common_website")}
                />
            )}
        </span>
    );
}
