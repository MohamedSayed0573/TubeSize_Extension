import useTrackingPolicy from "@hooks/useTrackingPolicy";

import {
    Field,
    FieldDescription,
    FieldGroup,
    FieldLabel,
    FieldLegend,
    FieldSet,
} from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { t } from "@/i18n/t";

export default function TrackingSettings() {
    const { query, updateMutation } = useTrackingPolicy();
    if (query.data === undefined) return null;

    return (
        <FieldSet>
            <FieldLegend>{t("settings_tracking_legend")}</FieldLegend>
            <FieldDescription className="text-xs text-zinc-400">
                {t("settings_tracking_description")}
            </FieldDescription>

            <FieldGroup className="gap-3 rounded-lg border border-white/5 bg-white/4 p-3 transition-all duration-300 hover:border-white/15 hover:bg-white/8">
                <Field orientation="horizontal">
                    <FieldLabel htmlFor="trackingEnabledToggle">
                        {t("settings_tracking_enable")}
                    </FieldLabel>
                    <Switch
                        id="trackingEnabledToggle"
                        className="cursor-pointer"
                        checked={query.data}
                        disabled={updateMutation.isPending}
                        onCheckedChange={(checked) => updateMutation.mutate(checked)}
                    />
                </Field>
            </FieldGroup>
        </FieldSet>
    );
}
