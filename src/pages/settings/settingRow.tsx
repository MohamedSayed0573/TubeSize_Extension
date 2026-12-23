import { Label } from "@components/ui/label";
import { Switch } from "@components/ui/switch";
import { cn } from "@shared/utils/utils";
import type { ReactNode } from "react";

import { SETTINGS_FOCUS_RING, settingDescriptionId } from "./settingsA11y";

type SettingsSectionProps = {
    id: string;
    title: string;
    children: ReactNode;
};

/** Titled group of related settings rendered as one card with divided rows. */
export function SettingsSection({ id, title, children }: SettingsSectionProps) {
    const headingId = `${id}-heading`;
    return (
        <section aria-labelledby={headingId} className="flex flex-col gap-1">
            <h2 id={headingId} className="px-1 text-[11.5px] font-semibold text-zinc-400">
                {title}
            </h2>
            <div className="divide-y divide-white/6 rounded-xl border border-white/8 bg-white/3">
                {children}
            </div>
        </section>
    );
}

type SettingRowProps = {
    controlId: string;
    title: string;
    description?: string;
    control: ReactNode;
    dimmed?: boolean;
    children?: ReactNode;
};

/** One setting: title + optional help text on the start side, its control on the end side. */
export function SettingRow({
    controlId,
    title,
    description,
    control,
    dimmed,
    children,
}: SettingRowProps) {
    return (
        <div className="flex flex-col gap-2 px-3 py-2">
            <div className="flex items-center gap-3">
                <div
                    className={cn(
                        "flex min-w-0 flex-1 flex-col gap-0.5 transition-opacity",
                        dimmed && "opacity-50",
                    )}
                >
                    <Label
                        htmlFor={controlId}
                        className="cursor-pointer text-[13px] leading-snug font-medium text-zinc-100"
                    >
                        {title}
                    </Label>
                    {description && (
                        <p
                            id={settingDescriptionId(controlId)}
                            className="text-[11px] leading-snug text-zinc-400"
                        >
                            {description}
                        </p>
                    )}
                </div>
                {control}
            </div>
            {children}
        </div>
    );
}

type SettingSwitchRowProps = {
    id: string;
    title: string;
    description: string;
    checked: boolean;
    disabled?: boolean;
    dimmed?: boolean;
    onCheckedChange: (checked: boolean) => void;
    children?: ReactNode;
};

export function SettingSwitchRow({
    id,
    title,
    description,
    checked,
    disabled,
    dimmed,
    onCheckedChange,
    children,
}: SettingSwitchRowProps) {
    return (
        <SettingRow
            controlId={id}
            title={title}
            description={description}
            dimmed={dimmed}
            control={
                <Switch
                    id={id}
                    aria-describedby={settingDescriptionId(id)}
                    className={`cursor-pointer ${SETTINGS_FOCUS_RING}`}
                    checked={checked}
                    disabled={disabled}
                    onCheckedChange={onCheckedChange}
                />
            }
        >
            {children}
        </SettingRow>
    );
}
