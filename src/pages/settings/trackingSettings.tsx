import useTrackingPolicy from "@hooks/useTrackingPolicy";

import { t } from "@/i18n/t";

import { SettingToggleSection } from "./settingToggleSection";

export default function TrackingSettings() {
    const { query, updateMutation } = useTrackingPolicy();
    if (query.data === undefined) return null;

    return (
        <SettingToggleSection
            id="trackingEnabledToggle"
            legend={t("settings_tracking_legend")}
            description={t("settings_tracking_description")}
            label={t("settings_tracking_enable")}
            checked={query.data}
            disabled={updateMutation.isPending}
            onCheckedChange={(checked) => updateMutation.mutate(checked)}
        />
    );
}
