import useTrackingPolicy from "@hooks/useTrackingPolicy";

import { t } from "@/i18n/t";

import { SettingSwitchRow } from "./settingRow";

export default function TrackingSettings() {
    const { query, updateMutation } = useTrackingPolicy();
    if (query.data === undefined) return null;

    return (
        <SettingSwitchRow
            id="trackingEnabledToggle"
            title={t("settings_tracking_enable")}
            description={t("settings_tracking_description")}
            checked={query.data}
            disabled={updateMutation.isPending}
            onCheckedChange={(checked) => updateMutation.mutate(checked)}
        />
    );
}
