import { AlertDialogBasic } from "@components/alertDialogBasic";
import { cn } from "@shared/utils/utils";
import { Trash2 } from "lucide-react";
import { useState } from "react";

import { t } from "@/i18n/t";

const HEADER_TRIGGER_CLASS =
    "font-mono text-stone-300 hover:border-red-900/70 hover:bg-red-950/40 hover:text-red-400 aria-expanded:border-red-900/70 aria-expanded:bg-red-950/40 aria-expanded:text-red-400";

// Row triggers stay hidden until the row is hovered or the button is focused.
const ROW_TRIGGER_CLASS =
    "text-neutral-500 opacity-0 transition-opacity group-hover/row:opacity-100 hover:bg-red-950/40 hover:text-red-400 focus-visible:opacity-100 aria-expanded:opacity-100";

/**
 * Confirm-then-delete trigger for one slice of stored usage (a site, a day, or
 * a watched video). Failures are logged and the trigger re-enables.
 */
export default function DeleteDataButton({
    label,
    warning,
    onDelete,
    iconOnly = false,
    className,
}: {
    label: string;
    warning: string;
    onDelete: () => Promise<void>;
    iconOnly?: boolean;
    className?: string;
}) {
    const [isPending, setIsPending] = useState(false);

    const handleConfirm = () => {
        setIsPending(true);
        void onDelete()
            .catch((err: unknown) => {
                console.error("Failed to delete usage data:", err);
            })
            .finally(() => {
                setIsPending(false);
            });
    };

    return (
        <AlertDialogBasic
            descriptionText={warning}
            buttonText={label}
            icon={iconOnly ? <Trash2 /> : undefined}
            leadingIcon={iconOnly ? undefined : <Trash2 />}
            size={iconOnly ? "icon-sm" : "lg"}
            variant={iconOnly ? "ghost" : "outline"}
            className={cn(iconOnly ? ROW_TRIGGER_CLASS : HEADER_TRIGGER_CLASS, className)}
            disabled={isPending}
            media={<Trash2 />}
            confirmText={t("common_delete")}
            confirmVariant="destructive"
            onConfirm={handleConfirm}
        />
    );
}
