import { cn } from "@shared/utils/utils";

import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { t } from "@/i18n/t";

type Props = {
    checked: boolean;
    disabled: boolean;
    className?: string;
    onCheckedChange: (checked: boolean) => void;
};

export function IncludeAudioToggle({ checked, disabled, className, onCheckedChange }: Props) {
    return (
        <FieldGroup
            className={cn("rounded-lg border border-teal-950 bg-stone-800 px-3 py-1.5", className)}
        >
            <Field orientation="horizontal">
                <FieldLabel
                    htmlFor="includeAudioToggle"
                    className="cursor-pointer text-xs font-medium text-zinc-400"
                >
                    {t("popup_includeAudio")}
                </FieldLabel>
                <Switch
                    id="includeAudioToggle"
                    size="sm"
                    className="cursor-pointer"
                    checked={checked}
                    disabled={disabled}
                    onCheckedChange={onCheckedChange}
                />
            </Field>
        </FieldGroup>
    );
}
