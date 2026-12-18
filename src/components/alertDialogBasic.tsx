import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogTrigger,
} from "@components/ui/alertDialog";
import { Button } from "@components/ui/button";
import type { ComponentProps, ReactNode } from "react";

import { t } from "@/i18n/t";

export function AlertDialogBasic({
    descriptionText,
    buttonText,
    icon,
    disabled,
    variant = "outline",
    size,
    className,
    onConfirm,
}: {
    descriptionText: string;
    /** Trigger label; becomes the accessible name only when `icon` is given. */
    buttonText: string;
    /** Renders an icon-only trigger labelled by `buttonText`. */
    icon?: ReactNode;
    disabled?: boolean;
    className?: string;
    size?: ComponentProps<typeof Button>["size"];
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
                        className={className}
                        disabled={disabled}
                        aria-label={icon ? buttonText : undefined}
                        title={icon ? buttonText : undefined}
                    >
                        {icon ?? buttonText}
                    </Button>
                }
            />
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>{t("common_areYouSure")}</AlertDialogTitle>
                    <AlertDialogDescription>{descriptionText}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel>{t("common_cancel")}</AlertDialogCancel>
                    <AlertDialogAction onClick={onConfirm}>
                        {t("common_continue")}
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
