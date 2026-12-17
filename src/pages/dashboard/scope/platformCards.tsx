import type { UsageScope } from "@app-types/types";
import { usePlatformTotals } from "@hooks/useUsage";
import { getPlatformDisplayName } from "@shared/domain/platformUrl";
import { buildPlatformPath } from "@shared/extension/routes";
import { formatBytes } from "@shared/utils/format";
import { cn } from "@shared/utils/utils";
import { ChevronRight } from "lucide-react";
import { Link } from "react-router";

import { PlatformLogo } from "../platform/platformLogos";
import { PLATFORM_THEME } from "../platform/platformTheme";

export default function PlatformCards({ scope }: { scope: UsageScope }) {
    const { data: totals, isPending } = usePlatformTotals(scope);
    if (isPending || totals.length === 0) return null;

    return (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {totals.map(({ platform, bytes }) => (
                <Link
                    key={platform}
                    to={buildPlatformPath(platform, scope)}
                    className={cn(
                        "group border-dash-border bg-dash-surface hover:border-dash-border-strong hover:bg-dash-surface-raised focus-visible:outline-dash-accent/60 flex items-center gap-3 rounded-xl border border-l-6 p-3 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2",
                        PLATFORM_THEME[platform].card,
                    )}
                >
                    <PlatformLogo platform={platform} size="sm" />
                    <div className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-sm font-medium text-zinc-100">
                            {getPlatformDisplayName(platform)}
                        </span>
                        <span className="truncate font-mono text-base font-semibold text-zinc-50 tabular-nums">
                            {formatBytes(bytes)}
                        </span>
                    </div>
                    <ChevronRight
                        className="size-4 shrink-0 text-zinc-500 transition-colors group-hover:text-zinc-200 rtl:rotate-180"
                        aria-hidden="true"
                    />
                </Link>
            ))}
        </div>
    );
}
