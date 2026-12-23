import useOptionalPermission from "@hooks/useOptionalPermission";
import useTrackingPolicy from "@hooks/useTrackingPolicy";

import { t } from "@/i18n/t";

import { SettingSwitchRow } from "./settingRow";

export default function DownloadTrackingSettings() {
    const { query, isToggling, toggle } = useOptionalPermission("downloads");
    const isEnabled = query.data ?? false;
    const { query: trackingQuery } = useTrackingPolicy();
    const isTrackingOff = trackingQuery.data === false;

    return (
        <SettingSwitchRow
            id="downloadTrackingToggle"
            title={t("settings_downloadTracking_enable")}
            description={t("settings_downloadTracking_description")}
            checked={isEnabled}
            disabled={query.isPending || isToggling || isTrackingOff}
            dimmed={isTrackingOff}
            onCheckedChange={(checked) => {
                toggle(checked);
            }}
        />
    );
}
