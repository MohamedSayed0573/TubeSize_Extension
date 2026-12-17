import SiteIcon from "@components/siteIcon";
import { chromeNavigate } from "@shared/extension/browser";
import type { ExtensionPageTarget } from "@shared/extension/routes";
import { formatBytes } from "@shared/utils/format";
import { Calendar, ChevronRight } from "lucide-react";
import { useState } from "react";

function splitSize(formatted: string): { value: string; unit: string } {
    const [value, unit] = formatted.split(" ");
    return { value: value ?? "", unit: unit ?? "" };
}

interface PopupUsageProps {
    text: string;
    usage: number | undefined;
    navigateTo: ExtensionPageTarget;
    variant?: "todayUsage" | "siteUsage";
    origin?: string;
}

/** One clickable row of the usage summary panel; renders nothing for 0 B. */
export default function PopupUsage({ text, usage, navigateTo, variant, origin }: PopupUsageProps) {
    if (!usage) return;

    const { value, unit } = splitSize(formatBytes(usage));

    return (
        <button
            type="button"
            onClick={() => chromeNavigate(navigateTo)}
            className="group flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-start transition-colors hover:bg-white/5 focus-visible:bg-white/6 focus-visible:outline-none"
        >
            <span className="flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-sm">
                {variant === "todayUsage" ? (
                    <TodayIcon />
                ) : (
                    <SiteIcon origin={origin} className="size-full object-cover text-zinc-400" />
                )}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[11px] text-zinc-400" title={text}>
                    {text}
                </span>
                <span className="self-start whitespace-nowrap tabular-nums" dir="ltr">
                    <span className="text-[13px] font-semibold text-white">{value}</span>
                    <span className="ms-0.5 text-[10.5px] text-zinc-500">{unit}</span>
                </span>
            </span>
            <ChevronRight
                className="size-3.5 shrink-0 text-zinc-600 transition-colors group-hover:text-zinc-300 rtl:rotate-180"
                aria-hidden="true"
            />
        </button>
    );
}

/** Calendar glyph with today's day of the month inside it. */
function TodayIcon() {
    const [date] = useState(() => new Date());

    return (
        <span className="relative flex size-6 text-zinc-300" aria-hidden="true">
            <Calendar className="size-6" strokeWidth={2} />
            <span className="absolute inset-0 flex items-center justify-center pt-1.5 text-[10px] font-semibold tabular-nums">
                {date.getDate()}
            </span>
        </span>
    );
}
