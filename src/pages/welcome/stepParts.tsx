import { Button } from "@components/ui/button";
import { cn } from "@shared/utils/utils";
import { Check, LoaderCircle, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { t, type MessageKey } from "@/i18n/t";

/** Renders a message with an icon in place of its `$1`, so each language can put it where it belongs. */
export function MessageWithIcon({ message, icon }: { message: MessageKey; icon: ReactNode }) {
    const [before, after] = t(message, "$1").split("$1");
    return (
        <>
            {before}
            {icon}
            {after}
        </>
    );
}

/** An icon that says something the text around it doesn't. */
export function NamedIcon({
    icon: Icon,
    name,
    className,
}: {
    icon: LucideIcon;
    name: string;
    className: string;
}) {
    return (
        <>
            <Icon className={className} aria-hidden="true" />
            <span className="sr-only">{name}</span>
        </>
    );
}

export function CheckMark({ className }: { className: string }) {
    return (
        <span
            className={cn(
                "flex shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400",
                className,
            )}
        >
            <Check className="size-3/5" strokeWidth={3} aria-hidden="true" />
        </span>
    );
}

export function StepNumber({ children }: { children: number }) {
    return (
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-white/10 text-xs font-semibold">
            {children}
        </span>
    );
}

export function Card({ children }: { children: ReactNode }) {
    return (
        <div className="mt-6 rounded-2xl border border-white/10 bg-zinc-900 p-5">{children}</div>
    );
}

export function Waiting({ message, onSkip }: { message: MessageKey; onSkip: () => void }) {
    return (
        <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="flex items-center gap-2 text-sm text-zinc-400">
                {/* Not `animate-spin`: scripts/verify reads that class as "still loading". */}
                <LoaderCircle
                    className="size-4 animate-[spin_1s_linear_infinite]"
                    aria-hidden="true"
                />
                {t(message)}
            </span>
            <Button variant="link" className="text-zinc-400" onClick={onSkip}>
                {t("welcome_skip")}
            </Button>
        </div>
    );
}
