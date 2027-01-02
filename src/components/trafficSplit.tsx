import { formatBytes } from "@shared/utils/format";
import { cn } from "@shared/utils/utils";
import { ArrowDown, ArrowUp, type LucideIcon } from "lucide-react";

import { t } from "@/i18n/t";

function Direction({
    icon: Icon,
    label,
    bytes,
}: {
    icon: LucideIcon;
    label: string;
    bytes: number;
}) {
    return (
        <span className="inline-flex items-center gap-0.5" title={label}>
            <Icon className="size-3" aria-hidden="true" />
            <span className="sr-only">{label}</span>
            {formatBytes(bytes)}
        </span>
    );
}

export default function TrafficSplit({
    totalBytes,
    uploadedBytes,
    className = "font-mono text-xs",
}: {
    totalBytes: number;
    uploadedBytes: number;
    className?: string;
}) {
    return (
        <span className={cn("block text-zinc-400 tabular-nums", className)}>
            <Direction
                icon={ArrowDown}
                label={t("common_downloaded")}
                bytes={totalBytes - uploadedBytes}
            />{" "}
            <Direction icon={ArrowUp} label={t("common_uploaded")} bytes={uploadedBytes} />
        </span>
    );
}
