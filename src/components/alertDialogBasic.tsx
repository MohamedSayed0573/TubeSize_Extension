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
import type { ComponentProps, ReactNode } from "react";

import { t } from "@/i18n/t";

const mediaClassName = "bg-destructive/10 text-destructive";

export function AlertDialogBasic({
    descriptionText,
    buttonText,
    icon,
    leadingIcon,
    disabled,
    variant = "outline",
    size,
    className,
    confirmText,
    confirmVariant = "default",
    media,
    onConfirm,
}: {
    descriptionText: string;
    /** Trigger label; becomes the accessible name only when `icon` is given. */
    buttonText: string;
    /** Renders an icon-only trigger labelled by `buttonText`. */
    icon?: ReactNode;
    /** Icon rendered before `buttonText` on a labelled trigger. */
    leadingIcon?: ReactNode;
    disabled?: boolean;
    className?: string;
    size?: ComponentProps<typeof Button>["size"];
    /** Confirm button label; defaults to "Continue". */
    confirmText?: string;
    confirmVariant?: ComponentProps<typeof Button>["variant"];
    /** Optional icon badge shown beside the dialog title. */
    media?: ReactNode;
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
                        {icon ?? (
                            <>
                                {leadingIcon}
                                {buttonText}
                            </>
                        )}
                    </Button>
                }
            />
            <AlertDialogContent>
                <AlertDialogHeader>
                    {media && (
                        <AlertDialogMedia className={mediaClassName}>{media}</AlertDialogMedia>
                    )}
                    <AlertDialogTitle>{t("common_areYouSure")}</AlertDialogTitle>
                    <AlertDialogDescription>{descriptionText}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel>{t("common_cancel")}</AlertDialogCancel>
                    <AlertDialogAction variant={confirmVariant} onClick={onConfirm}>
                        {confirmText ?? t("common_continue")}
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
