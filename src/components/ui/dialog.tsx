import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { cn } from "@shared/utils/utils";
import type * as React from "react";

function Dialog({ ...props }: DialogPrimitive.Root.Props) {
    return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
    return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogClose({ ...props }: DialogPrimitive.Close.Props) {
    return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogContent({ className, ...props }: DialogPrimitive.Popup.Props) {
    return (
        <DialogPrimitive.Portal data-slot="dialog-portal">
            <DialogPrimitive.Backdrop
                data-slot="dialog-overlay"
                className="fixed inset-0 isolate z-50 bg-black/40 duration-100 supports-backdrop-filter:backdrop-blur-xs"
            />
            <DialogPrimitive.Popup
                data-slot="dialog-content"
                className={cn(
                    "bg-popover text-popover-foreground ring-foreground/10 fixed start-1/2 top-1/2 z-50 grid max-h-[calc(100%-2rem)] max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 overflow-auto rounded-xl p-4 ring-1 duration-100 outline-none rtl:translate-x-1/2",
                    className,
                )}
                {...props}
            />
        </DialogPrimitive.Portal>
    );
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
    return (
        <DialogPrimitive.Title
            data-slot="dialog-title"
            className={cn("font-heading text-base font-medium", className)}
            {...props}
        />
    );
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
    return (
        <div
            data-slot="dialog-footer"
            className={cn("flex flex-wrap items-center justify-end gap-2", className)}
            {...props}
        />
    );
}

export { Dialog, DialogClose, DialogContent, DialogFooter, DialogTitle, DialogTrigger };
