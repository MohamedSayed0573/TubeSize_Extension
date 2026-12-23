import useWelcomeStep, { type WelcomeStep } from "@hooks/useWelcomeStep";
import { getToolbarLayout, type ToolbarLayout } from "@shared/extension/toolbar";
import { cn } from "@shared/utils/utils";
import { Puzzle } from "lucide-react";

import { t, type MessageKey } from "@/i18n/t";

import { CheckMark, MessageWithIcon, NamedIcon } from "./stepParts";
import { AllSet, OpenDashboardStep, PinStep } from "./steps";

const TITLES = {
    pin: "welcome_pin_title",
    "open-dashboard": "welcome_open_title",
    done: "welcome_done_title",
} as const satisfies Record<WelcomeStep["name"], MessageKey>;

export default function WelcomePage() {
    const { step, skip } = useWelcomeStep();
    if (!step) return null;

    const toolbar = getToolbarLayout();

    return (
        <main className="relative min-h-screen px-6 pt-40 pb-10 text-zinc-100 lg:px-[8%] lg:pt-[11vh]">
            {step.name !== "done" && <ToolbarArrow toolbar={toolbar} step={step.name} />}
            {/* Opposite the toolbar buttons: the browser's extensions menu covers their corner and stays open after pinning. */}
            <section
                className={cn("w-full max-w-130", toolbar.dir === "rtl" ? "ml-auto" : "mr-auto")}
            >
                <div aria-live="polite">
                    <StatusLine
                        pinned={
                            step.name === "open-dashboard" || (step.name === "done" && step.pinned)
                        }
                    />
                    <h1 className="mt-5 text-3xl font-semibold">{t(TITLES[step.name])}</h1>
                </div>
                {step.name === "pin" && <PinStep browserDir={toolbar.dir} onSkip={skip} />}
                {step.name === "open-dashboard" && (
                    <OpenDashboardStep
                        browserDir={toolbar.dir}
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

function ToolbarArrow({
    toolbar,
    step,
}: {
    toolbar: ToolbarLayout;
    step: Exclude<WelcomeStep["name"], "done">;
}) {
    const offset = step === "pin" ? toolbar.puzzleOffsetPx : toolbar.iconOffsetPx;
    return (
        // Zero width, so the content is centered on the offset.
        <aside
            className="absolute top-3 flex w-0 flex-col items-center gap-2"
            style={toolbar.dir === "rtl" ? { left: offset } : { right: offset }}
        >
            {/* Lucide's arrow-up with a longer shaft. */}
            <svg
                viewBox="0 0 24 27"
                className="w-24 text-sky-400 motion-safe:animate-[welcome-nudge_1.6s_ease-in-out_infinite]"
                fill="none"
                stroke="currentColor"
                strokeWidth={2.5}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
            >
                <path d="m5 12 7-7 7 7M12 25V5" />
            </svg>
            <p className="flex items-center gap-1.5 text-sm font-medium whitespace-nowrap text-sky-300">
                {step === "pin" ? (
                    <MessageWithIcon
                        message="welcome_pin_arrow"
                        icon={
                            <NamedIcon
                                icon={Puzzle}
                                name={t("welcome_puzzlePiece")}
                                className="size-4.5"
                            />
                        }
                    />
                ) : (
                    <MessageWithIcon
                        message="welcome_open_arrow"
                        icon={
                            <img
                                src="/icons/icon-32.png"
                                alt={t("welcome_tubeSizeIcon")}
                                className="size-5"
                            />
                        }
                    />
                )}
            </p>
        </aside>
    );
}
