import { Button } from "@components/ui/button";
import useLanguage from "@hooks/useLanguage";
import type { ToolbarLayout } from "@shared/extension/toolbar";
import {
    ChevronLeft,
    ChevronRight,
    EllipsisVertical,
    ExternalLink,
    Pin,
    Puzzle,
} from "lucide-react";

import { t } from "@/i18n/t";

import { Card, CheckMark, MessageWithIcon, NamedIcon, StepNumber, Waiting } from "./stepParts";
import { OpenDashboardDemo, PinDemo } from "./toolbarDemo";

interface StepProps {
    browserDir: ToolbarLayout["dir"];
    onSkip: () => void;
}

export function PinStep({ browserDir, onSkip }: StepProps) {
    return (
        <>
            <p className="mt-2 text-base text-zinc-400">{t("welcome_pin_why")}</p>
            <Card>
                <PinDemo browserDir={browserDir} />
            </Card>
            <ol className="mt-5 flex flex-col gap-2.5 text-base">
                <li className="flex items-center gap-2.5">
                    <StepNumber>{1}</StepNumber>
                    <span>
                        <MessageWithIcon
                            message="welcome_pin_step1"
                            icon={<Puzzle className="inline size-[1.2em] text-sky-300" />}
                        />
                    </span>
                </li>
                <li className="flex items-start gap-2.5">
                    <StepNumber>{2}</StepNumber>
                    <span>
                        <MessageWithIcon
                            message="welcome_pin_step2"
                            icon={<Pin className="inline size-[1.2em] text-sky-300" />}
                        />
                        <span className="block text-sm text-zinc-400">
                            <MessageWithIcon
                                message="welcome_pin_noPin"
                                icon={
                                    <NamedIcon
                                        icon={EllipsisVertical}
                                        name={t("welcome_moreMenu")}
                                        className="inline size-[1.1em]"
                                    />
                                }
                            />
                        </span>
                    </span>
                </li>
            </ol>
            <Waiting message="welcome_pin_waiting" onSkip={onSkip} />
        </>
    );
}

export function OpenDashboardStep({
    browserDir,
    popupOpen,
    onSkip,
}: StepProps & { popupOpen: boolean }) {
    return (
        <>
            <p className="mt-2 text-base text-zinc-400">{t("welcome_open_why")}</p>
            <Card>
                <OpenDashboardDemo browserDir={browserDir} />
            </Card>
            <ol className="mt-5 flex flex-col gap-2.5 text-base">
                <li
                    className="flex items-center gap-2.5 not-aria-[current]:text-zinc-500"
                    aria-current={popupOpen ? undefined : "step"}
                >
                    {popupOpen ? <CheckMark className="size-6" /> : <StepNumber>{1}</StepNumber>}
                    <span>
                        <MessageWithIcon
                            message="welcome_open_step1"
                            icon={
                                <img
                                    src="/icons/icon-32.png"
                                    alt=""
                                    className="inline size-[1.2em]"
                                />
                            }
                        />
                    </span>
                </li>
                <li
                    className="flex items-center gap-2.5 aria-[current]:font-semibold aria-[current]:text-sky-300"
                    aria-current={popupOpen ? "step" : undefined}
                >
                    <StepNumber>{2}</StepNumber>
                    {t("welcome_open_step2", t("popup_dashboard"))}
                </li>
            </ol>
            <Waiting message="welcome_open_waiting" onSkip={onSkip} />
        </>
    );
}

export function AllSet({ pinned }: { pinned: boolean }) {
    const { language } = useLanguage();
    const next = (
        <NamedIcon
            icon={language === "ar" ? ChevronLeft : ChevronRight}
            name={t("welcome_then")}
            className="size-5 text-zinc-500"
        />
    );
    return (
        <>
            <p className="mt-2 text-base text-zinc-400">{t("welcome_done_body")}</p>
            <Card>
                <div className="flex min-h-49 flex-col justify-center gap-5">
                    <p className="text-base font-medium">{t("welcome_done_reminder")}</p>
                    <p className="flex flex-wrap items-center gap-3 text-base">
                        {!pinned && (
                            <>
                                <NamedIcon
                                    icon={Puzzle}
                                    name={t("welcome_puzzlePiece")}
                                    className="size-6 text-sky-300"
                                />
                                {next}
                            </>
                        )}
                        <img src="/icons/icon-48.png" alt="" className="size-7" />
                        {t("welcome_tubeSizeIcon")}
                        {next}
                        <span className="flex items-center gap-1.5 rounded-lg border border-white/8 bg-white/8 px-3 py-1.5 text-sm">
                            {t("popup_dashboard")}
                            <ExternalLink className="size-3.5 opacity-70" aria-hidden="true" />
                        </span>
                    </p>
                </div>
            </Card>
            <Button size="lg" className="mt-6 px-5" onClick={() => window.close()}>
                {t("welcome_closeTab")}
            </Button>
        </>
    );
}
