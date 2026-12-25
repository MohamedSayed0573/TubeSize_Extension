import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogMedia,
    AlertDialogTitle,
    AlertDialogTrigger,
} from "@components/ui/alertDialog";
import { Button } from "@components/ui/button";
import { Trash2 } from "lucide-react";
import { type ComponentProps, type ReactNode, useState } from "react";

import { t } from "@/i18n/t";

export function AlertDialogBasic({
    descriptionText,
    buttonText,
    disabled,
    variant = "outline",
    size,
    title,
    className,
    destructive = false,
    onConfirm,
}: {
    descriptionText: string;
    buttonText: ReactNode;
    disabled?: boolean;
    className?: string;
    size?: ComponentProps<typeof Button>["size"];
    title?: string;
    destructive?: boolean;
    variant?:
        | "link"
        | "default"
        | "outline"
        | "secondary"
        | "ghost"
        | "destructive"
        | null
        | undefined;
    onConfirm: () => Promise<void> | void;
}) {
    const [isOpen, setIsOpen] = useState(false);
    const [status, setStatus] = useState<"idle" | "pending" | "failed">("idle");

    const handleOpenChange = (open: boolean) => {
        if (status === "pending") return;
        setStatus("idle");
        setIsOpen(open);
    };

    const handleConfirm = async () => {
        setStatus("pending");
        try {
            await onConfirm();
            setStatus("idle");
            setIsOpen(false);
        } catch (err) {
            console.error("Confirmed action failed:", err);
            setStatus("failed");
        }
    };

    return (
        <AlertDialog open={isOpen} onOpenChange={handleOpenChange}>
            <AlertDialogTrigger
                render={
                    <Button
                        variant={variant}
                        size={size}
                        title={title}
                        className={className}
                        disabled={disabled || status === "pending"}
                    >
                        {buttonText}
                    </Button>
                }
            />
            <AlertDialogContent>
                <AlertDialogHeader>
                    {destructive && (
                        <AlertDialogMedia className="bg-destructive/10 text-destructive">
                            <Trash2 />
                        </AlertDialogMedia>
                    )}
                    <AlertDialogTitle>{t("common_areYouSure")}</AlertDialogTitle>
                    <AlertDialogDescription>{descriptionText}</AlertDialogDescription>
                </AlertDialogHeader>
                {status === "failed" && (
                    <p role="alert" className="text-destructive text-sm">
                        {t("common_somethingWentWrong")}
                    </p>
                )}
                <AlertDialogFooter>
                    <AlertDialogCancel disabled={status === "pending"}>
                        {t("common_cancel")}
                    </AlertDialogCancel>
                    <Button
                        variant={destructive ? "destructive" : "default"}
                        disabled={status === "pending"}
                        focusableWhenDisabled
                        onClick={() => void handleConfirm()}
                    >
                        {t(destructive ? "common_delete" : "common_continue")}
                    </Button>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
