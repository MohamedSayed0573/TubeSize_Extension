import { formatBytes } from "@shared/utils/format";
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
}: {
    totalBytes: number;
    uploadedBytes: number;
}) {
    return (
        <span className="block font-mono text-xs text-zinc-400 tabular-nums">
            <Direction
                icon={ArrowDown}
                label={t("dashboard_downloaded")}
                bytes={totalBytes - uploadedBytes}
            />{" "}
            <Direction icon={ArrowUp} label={t("dashboard_uploaded")} bytes={uploadedBytes} />
        </span>
    );
}
