import useWelcomeStep, { type WelcomeStep } from "@hooks/useWelcomeStep";
import { getBrowserDir, type BrowserDir } from "@shared/extension/toolbar";
import { cn } from "@shared/utils/utils";
import { Puzzle } from "lucide-react";

import { t, type MessageKey } from "@/i18n/t";

import { CheckMark } from "./stepParts";
import { AllSet, OpenDashboardStep, PinStep } from "./steps";

const TITLES = {
    pin: "welcome_pin_title",
    "open-dashboard": "welcome_open_title",
    done: "welcome_done_title",
} as const satisfies Record<WelcomeStep["name"], MessageKey>;

export default function WelcomePage() {
    const { step, skip } = useWelcomeStep();
    if (!step) return null;

    const browserDir = getBrowserDir();

    return (
        <main className="relative min-h-screen px-6 pt-36 pb-10 text-zinc-100 lg:px-[8%] lg:pt-[11vh]">
            {step.name !== "done" && <ToolbarHint browserDir={browserDir} step={step.name} />}
            {/* Opposite the toolbar buttons: the browser's extensions menu covers their corner and stays open after pinning. */}
            <section
                className={cn("w-full max-w-130", browserDir === "rtl" ? "ml-auto" : "mr-auto")}
            >
                <div aria-live="polite">
                    <StatusLine
                        pinned={
                            step.name === "open-dashboard" || (step.name === "done" && step.pinned)
                        }
                    />
                    <h1 className="mt-5 text-3xl font-semibold">{t(TITLES[step.name])}</h1>
                </div>
                {step.name === "pin" && <PinStep browserDir={browserDir} onSkip={skip} />}
                {step.name === "open-dashboard" && (
                    <OpenDashboardStep
                        browserDir={browserDir}
                        popupOpen={step.popupOpen}
                        onSkip={skip}
                    />
                )}
                {step.name === "done" && <AllSet pinned={step.pinned} />}
            </section>
        </main>
    );
}

function StatusLine({ pinned }: { pinned: boolean }) {
    return (
        <p className="flex h-7 items-center gap-2.5 text-sm font-medium text-zinc-300">
            {pinned ? (
                <CheckMark className="size-7 motion-safe:animate-[welcome-arrive_0.45s_cubic-bezier(0.2,1.4,0.4,1)]" />
            ) : (
                <img src="/icons/icon-48.png" alt="" className="size-7" />
            )}
            <span className={pinned ? "text-base font-semibold text-emerald-400" : undefined}>
                {t(pinned ? "welcome_pinned" : "welcome_installed")}
            </span>
        </p>
    );
}

/**
 * Marks the stretch of toolbar the extension buttons are in and shows the one to look for. It doesn't point at
 * an exact spot: no API reports one, and it moves with the browser, its window controls and other pinned extensions.
 */
function ToolbarHint({
    browserDir,
    step,
}: {
    browserDir: BrowserDir;
    step: Exclude<WelcomeStep["name"], "done">;
}) {
    return (
        <aside
            className={cn(
                "absolute top-0 flex w-80 max-w-[calc(100%-4.5rem)] flex-col items-center",
                browserDir === "rtl" ? "left-18" : "right-18",
            )}
        >
            <div className="h-1 w-full rounded-b-full bg-sky-400" />
            <div className="h-7 w-full bg-linear-to-b from-sky-400/25 to-transparent" />
            <div className="motion-safe:animate-[welcome-nudge_1.6s_ease-in-out_infinite]">
                {step === "pin" ? (
                    <Puzzle className="size-10 text-sky-300" aria-hidden="true" />
                ) : (
                    <img src="/icons/icon-48.png" alt="" className="size-10" />
                )}
            </div>
            <p className="mt-2 text-center text-sm font-medium text-sky-300">
                {t(step === "pin" ? "welcome_pin_hint" : "welcome_open_hint")}
            </p>
        </aside>
    );
}
