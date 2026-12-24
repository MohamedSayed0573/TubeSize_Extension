import type { UsageDeletion } from "@app-types/types";
import { AlertDialogBasic } from "@components/alertDialogBasic";
import { requestDeleteUsage } from "@shared/domain/usageClient";
import { Trash2 } from "lucide-react";
import { useState } from "react";

import { t } from "@/i18n/t";

import DisabledReason from "./disabledReason";

const HEADER_TRIGGER_CLASS =
    "font-mono text-xs text-stone-300 hover:border-red-900/70 hover:bg-red-950/40 hover:text-red-400 aria-expanded:border-red-900/70 aria-expanded:bg-red-950/40 aria-expanded:text-red-400";

const ROW_TRIGGER_CLASS =
    "text-neutral-500 opacity-0 transition-opacity group-hover/row:opacity-100 hover:bg-red-950/40 hover:text-red-400 focus-visible:opacity-100 aria-expanded:opacity-100";

export default function DeleteDataButton({
    label,
    warning,
    deletion,
    iconOnly = false,
    isEmpty = false,
}: {
    label: string;
    warning: string;
    deletion: UsageDeletion;
    iconOnly?: boolean;
    isEmpty?: boolean;
}) {
    const [isPending, setIsPending] = useState(false);

    const handleConfirm = () => {
        setIsPending(true);
        void requestDeleteUsage(deletion)
            .catch((err: unknown) => {
                console.error("Failed to delete usage data:", err);
            })
            .finally(() => {
                setIsPending(false);
            });
    };

    return (
        <DisabledReason reason={isEmpty ? t("dashboard_noUsage") : undefined}>
            <AlertDialogBasic
                descriptionText={warning}
                buttonText={
                    <>
                        <Trash2 />
                        {!iconOnly && label}
                    </>
                }
                title={iconOnly ? label : undefined}
                size={iconOnly ? "icon-sm" : "sm"}
                variant={iconOnly ? "ghost" : "outline"}
                className={iconOnly ? ROW_TRIGGER_CLASS : HEADER_TRIGGER_CLASS}
                disabled={isEmpty || isPending}
                destructive
                onConfirm={handleConfirm}
            />
        </DisabledReason>
    );
}
