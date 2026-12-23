import type { ToolbarLayout } from "@shared/extension/toolbar";
import { cn } from "@shared/utils/utils";
import { CircleUserRound, EllipsisVertical, MousePointer2, Pin, Puzzle } from "lucide-react";
import type { ReactNode } from "react";

import { t } from "@/i18n/t";

// Both demos are a 6s loop in which the cursor clicks a toolbar button, then a target in the menu that opens.
// The styles without the animations show the second click, which is what reduced motion gets.
const PRESSED = "motion-safe:animate-[welcome-demo-press_6s_linear_infinite]";
const TARGET =
    "bg-sky-400/20 text-sky-400 motion-safe:animate-[welcome-demo-target_6s_linear_infinite]";

interface DemoProps {
    browserDir: ToolbarLayout["dir"];
}

export function PinDemo({ browserDir }: DemoProps) {
    return (
        <ToolbarDemo
            browserDir={browserDir}
            iconClassName="motion-safe:animate-[welcome-demo-icon_6s_ease-out_infinite]"
            puzzleClassName={PRESSED}
            cursorClassName="[--first-end:78px] [--second-end:114px]"
            menuClassName="w-60"
        >
            <div className="text-xs font-medium text-zinc-400">{t("welcome_extensionsMenu")}</div>
            <div className="mt-3 flex items-center gap-2 text-sm">
                <img src="/icons/icon-32.png" alt="" className="size-5" />
                <span className="flex-1">TubeSize</span>
                <span
                    className={cn("flex size-7 items-center justify-center rounded-full", TARGET)}
                >
                    <Pin className="size-4" />
                </span>
                <EllipsisVertical className="size-4 text-zinc-500" />
            </div>
            <div className="mt-3 h-2 w-28 rounded-full bg-zinc-700" />
        </ToolbarDemo>
    );
}

export function OpenDashboardDemo({ browserDir }: DemoProps) {
    return (
        <ToolbarDemo
            browserDir={browserDir}
            iconClassName={PRESSED}
            cursorClassName="[--first-end:114px] [--second-end:133px]"
            menuClassName="w-52"
        >
            <div className="text-xs font-semibold">TubeSize</div>
            <div className="mt-3 flex gap-1.5 text-xs">
                <span className="flex h-7 w-16 items-center justify-center rounded-md bg-white/8 text-zinc-400">
                    {t("popup_settings")}
                </span>
                <span
                    className={cn("flex h-7 flex-1 items-center justify-center rounded-md", TARGET)}
                >
                    {t("popup_dashboard")}
                </span>
            </div>
            <div className="mt-3 h-2 w-28 rounded-full bg-zinc-700" />
            <div className="mt-2 h-2 w-20 rounded-full bg-zinc-700" />
        </ToolbarDemo>
    );
}

interface ToolbarDemoProps extends DemoProps {
    iconClassName: string;
    puzzleClassName?: string;
    /** Sets `--first-end` and `--second-end`: how far the two clicks are from the toolbar's end. */
    cursorClassName: string;
    menuClassName: string;
    children: ReactNode;
}

function ToolbarDemo({
    browserDir,
    iconClassName,
    puzzleClassName,
    cursorClassName,
    menuClassName,
    children,
}: ToolbarDemoProps) {
    return (
        <div className="relative h-49 overflow-hidden" dir={browserDir} aria-hidden="true">
            <div className="flex h-11 items-center gap-2 rounded-lg bg-zinc-800 px-3">
                <span className="h-6 flex-1 rounded-full bg-zinc-700/70" />
                <span
                    className={cn(
                        "flex size-7 items-center justify-center rounded-full",
                        iconClassName,
                    )}
                >
                    <img src="/icons/icon-32.png" alt="" className="size-5" />
                </span>
                <span
                    className={cn(
                        "flex size-7 items-center justify-center rounded-full",
                        puzzleClassName,
                    )}
                >
                    <Puzzle className="size-4.5 text-zinc-300" />
                </span>
                <CircleUserRound className="size-5 text-zinc-500" />
                <EllipsisVertical className="size-4 text-zinc-500" />
            </div>
            <div
                className={cn(
                    "absolute inset-e-16 top-12 rounded-lg bg-zinc-800 p-3 shadow-xl motion-safe:animate-[welcome-demo-menu_6s_linear_infinite]",
                    menuClassName,
                )}
            >
                {children}
            </div>
            {/* The zero-size span is the cursor's tip, so the click positions are the same in both directions. */}
            <span
                className={cn(
                    "absolute inset-e-(--second-end) top-25.5 size-0 motion-safe:animate-[welcome-demo-cursor_6s_ease-in-out_infinite]",
                    cursorClassName,
                )}
            >
                <MousePointer2 className="absolute -top-0.75 -left-0.75 size-5 fill-white text-zinc-950" />
            </span>
        </div>
    );
}
