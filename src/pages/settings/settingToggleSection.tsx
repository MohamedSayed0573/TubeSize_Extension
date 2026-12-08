import {
    Field,
    FieldDescription,
    FieldGroup,
    FieldLabel,
    FieldLegend,
    FieldSet,
} from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";

type SettingToggleSectionProps = {
    id: string;
    legend: string;
    description: string;
    label: string;
    checked: boolean;
    disabled?: boolean;
    onCheckedChange: (checked: boolean) => void;
};

export function SettingToggleSection({
    id,
    legend,
    description,
    label,
    checked,
    disabled,
    onCheckedChange,
}: SettingToggleSectionProps) {
    return (
        <FieldSet>
            <FieldLegend>{legend}</FieldLegend>
            <FieldDescription className="text-xs text-zinc-400">{description}</FieldDescription>

            <FieldGroup className="rounded-lg border border-white/5 bg-white/4 p-3 transition-all duration-300 hover:border-white/15 hover:bg-white/8">
                <Field orientation="horizontal">
                    <FieldLabel htmlFor={id}>{label}</FieldLabel>
                    <Switch
                        id={id}
                        className="cursor-pointer"
                        checked={checked}
                        disabled={disabled}
                        onCheckedChange={onCheckedChange}
                    />
                </Field>
            </FieldGroup>
        </FieldSet>
    );
}
