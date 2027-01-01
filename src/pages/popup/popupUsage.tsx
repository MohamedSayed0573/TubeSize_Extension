import SiteIcon from "@components/siteIcon";
import TrafficSplit from "@components/trafficSplit";
import { useCurrentDateKey } from "@hooks/useLiveDbQuery";
import { chromeNavigate } from "@shared/extension/browser";
import type { ExtensionPageTarget } from "@shared/extension/routes";
import { parseDateKey } from "@shared/utils/dateUtils";
import { formatBytes } from "@shared/utils/format";
import { Calendar, ChevronRight } from "lucide-react";

import { SizeValue } from "./sizeValue";

interface PopupUsageProps {
    text: string;
    usage: number | undefined;
    uploadedBytes: number | undefined;
    navigateTo: ExtensionPageTarget;
    variant?: "todayUsage" | "siteUsage";
    origin?: string;
}

export default function PopupUsage({
    text,
    usage,
    uploadedBytes = 0,
    navigateTo,
    variant,
    origin,
}: PopupUsageProps) {
    if (!usage) return;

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
                <span className="self-start">
                    <SizeValue size={formatBytes(usage)} />
                </span>
                <span className="self-start" dir="ltr">
                    <TrafficSplit
                        totalBytes={usage}
                        uploadedBytes={uploadedBytes}
                        className="font-[family-name:inherit] text-[10px] whitespace-nowrap"
                    />
                </span>
            </span>
            <ChevronRight
                className="size-3.5 shrink-0 text-zinc-600 transition-colors group-hover:text-zinc-300 rtl:rotate-180"
                aria-hidden="true"
            />
        </button>
    );
}

function TodayIcon() {
    const today = useCurrentDateKey();

    return (
        <span className="relative flex size-6 text-zinc-300" aria-hidden="true">
            <Calendar className="size-6" strokeWidth={2} />
            <span className="absolute inset-0 flex items-center justify-center pt-1.5 text-[10px] font-semibold tabular-nums">
                {parseDateKey(today).getDate()}
            </span>
        </span>
    );
}
