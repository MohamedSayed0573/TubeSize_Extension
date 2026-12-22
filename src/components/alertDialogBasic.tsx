import {
    AlertDialog,
    AlertDialogAction,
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
import type { ComponentProps, ReactNode } from "react";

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
    /** Warning icon and a red "Delete" button instead of "Continue". */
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
    onConfirm: () => void;
}) {
    return (
        <AlertDialog>
            <AlertDialogTrigger
                render={
                    <Button
                        variant={variant}
                        size={size}
                        title={title}
                        className={className}
                        disabled={disabled}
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
                <AlertDialogFooter>
                    <AlertDialogCancel>{t("common_cancel")}</AlertDialogCancel>
                    <AlertDialogAction
                        variant={destructive ? "destructive" : "default"}
                        onClick={onConfirm}
                    >
                        {t(destructive ? "common_delete" : "common_continue")}
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
