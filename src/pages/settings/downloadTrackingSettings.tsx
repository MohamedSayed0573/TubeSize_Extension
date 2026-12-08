import useOptionalPermission from "@hooks/useOptionalPermission";

import { t } from "@/i18n/t";

import { SettingToggleSection } from "./settingToggleSection";

export default function DownloadTrackingSettings() {
    const { query, isToggling, toggle } = useOptionalPermission("downloads");
    const isEnabled = query.data ?? false;
    const isDisabled = query.isPending || isToggling;

    return (
        <SettingToggleSection
            id="downloadTrackingToggle"
            legend={t("settings_downloadTracking_legend")}
            description={t("settings_downloadTracking_description")}
            label={t("settings_downloadTracking_enable")}
            checked={isEnabled}
            disabled={isDisabled}
            onCheckedChange={(checked) => {
                toggle(checked);
            }}
        />
    );
}
