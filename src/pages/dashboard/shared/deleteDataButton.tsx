import { AlertDialogBasic } from "@components/alertDialogBasic";
import { Trash2 } from "lucide-react";
import { useState } from "react";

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
            size={iconOnly ? "icon-sm" : "default"}
            variant={iconOnly ? "ghost" : "destructive"}
            className={className}
            disabled={isPending}
            onConfirm={handleConfirm}
        />
    );
}
