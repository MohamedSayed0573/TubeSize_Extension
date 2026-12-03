import useDownloadTrackingPermission from "@hooks/useDownloadTrackingPermission";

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

export default function DownloadTrackingSettings() {
    const { query, toggleMutation } = useDownloadTrackingPermission();
    const isEnabled = query.data ?? false;
    const isDisabled = query.isPending || toggleMutation.isPending;

    return (
        <FieldSet>
            <FieldLegend>{t("settings_downloadTracking_legend")}</FieldLegend>
            <FieldDescription className="text-xs text-zinc-400">
                {t("settings_downloadTracking_description")}
            </FieldDescription>

            <FieldGroup className="rounded-lg border border-white/5 bg-white/4 p-3 transition-all duration-300 hover:border-white/15 hover:bg-white/8">
                <Field orientation="horizontal">
                    <FieldLabel htmlFor="downloadTrackingToggle">
                        {t("settings_downloadTracking_enable")}
                    </FieldLabel>
                    <Switch
                        id="downloadTrackingToggle"
                        className="cursor-pointer"
                        checked={isEnabled}
                        disabled={isDisabled}
                        onCheckedChange={(checked) => {
                            toggleMutation.mutate(checked);
                        }}
                    />
                </Field>
            </FieldGroup>
        </FieldSet>
    );
}
