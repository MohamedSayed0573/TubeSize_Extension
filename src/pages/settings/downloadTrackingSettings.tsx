import useOptionalPermission from "@hooks/useOptionalPermission";

import { t } from "@/i18n/t";

import { SettingSwitchRow } from "./settingRow";

export default function DownloadTrackingSettings() {
    const { query, isToggling, toggle } = useOptionalPermission("downloads");
    const isEnabled = query.data ?? false;
    const isDisabled = query.isPending || isToggling;

    return (
        <SettingSwitchRow
            id="downloadTrackingToggle"
            title={t("settings_downloadTracking_enable")}
            description={t("settings_downloadTracking_description")}
            checked={isEnabled}
            disabled={isDisabled}
            onCheckedChange={(checked) => {
                toggle(checked);
            }}
        />
    );
}
