import { cn } from "@shared/utils/utils";
import type { ReactNode } from "react";

export default function DashboardBody({
    className,
    children,
}: {
    className?: string;
    children: ReactNode;
}) {
    return (
        <div className="bg-dash-bg flex flex-1 flex-col">
            <div className={cn("mx-auto flex w-full max-w-6xl flex-col px-6 py-6", className)}>
                {children}
            </div>
        </div>
    );
}
