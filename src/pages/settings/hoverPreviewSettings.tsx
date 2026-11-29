import type { SettingsMap } from "@app-types/types";
import useSettings from "@hooks/useSettings";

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

export default function HoverPreviewSettings({ settingsState }: { settingsState: SettingsMap }) {
    const isHoverPreviewEnabled = settingsState.hoverPreviewEnabled;

    const { updateSettingsMutation } = useSettings();
    const { mutate: updateSettings, isPending } = updateSettingsMutation;

    return (
        <FieldSet>
            <FieldLegend>{t("settings_hoverPreview_legend")}</FieldLegend>
            <FieldDescription className="text-xs text-zinc-400">
                {t("settings_hoverPreview_description")}
            </FieldDescription>

            <FieldGroup className="rounded-lg border border-white/5 bg-white/4 p-3 transition-all duration-300 hover:border-white/15 hover:bg-white/8">
                <Field orientation="horizontal">
                    <FieldLabel htmlFor="hoverPreviewToggle">
                        {t("settings_hoverPreview_enable")}
                    </FieldLabel>
                    <Switch
                        id="hoverPreviewToggle"
                        className="cursor-pointer"
                        checked={isHoverPreviewEnabled}
                        disabled={isPending}
                        onCheckedChange={(checked) => {
                            updateSettings({ hoverPreviewEnabled: checked });
                        }}
                    />
                </Field>
            </FieldGroup>
        </FieldSet>
    );
}
