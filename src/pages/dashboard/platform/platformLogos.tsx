import type { PlatformId } from "@app-types/types";
import { cn } from "@shared/utils/utils";

import { PLATFORM_THEME } from "./platformTheme";

export function PlatformLogo({
    platform,
    size = "md",
}: {
    platform: PlatformId;
    size?: "sm" | "md";
}) {
    const theme = PLATFORM_THEME[platform];

    return (
        <div
            className={cn(
                "bg-dash-bg flex shrink-0 items-center justify-center rounded-lg ring-1",
                size === "sm" ? "size-10 p-1.5" : "size-12 p-2",
                theme.ring,
            )}
        >
            <img
                src={theme.logo}
                alt={`${platform} logo`}
                className={size === "sm" ? "h-5 w-auto" : "h-6 w-auto"}
            />
        </div>
    );
}
