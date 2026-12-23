import { Tooltip, TooltipContent, TooltipTrigger } from "@components/ui/tooltip";
import type { ReactNode } from "react";

/** Explains a disabled button on hover. Without a `reason` the button behaves as usual. */
export default function DisabledReason({
    reason,
    children,
}: {
    reason: string | undefined;
    children: ReactNode;
}) {
    return (
        <Tooltip disabled={!reason}>
            <TooltipTrigger delay={200} render={<span className="block" />}>
                {children}
            </TooltipTrigger>
            <TooltipContent>{reason}</TooltipContent>
        </Tooltip>
    );
}
