import Spinner from "@components/spinner";
import { FieldSeparator } from "@components/ui/field";
import useSettings from "@hooks/useSettings";
import { SettingsFooter } from "@pages/settings/settingsFooter";
import ToasterSettings from "@pages/settings/toasterSettings";

import { t } from "@/i18n/t";

import DownloadTrackingSettings from "./downloadTrackingSettings";
import { LanguageSettings } from "./langSettings";
import { SettingToggleSection } from "./settingToggleSection";
import TrackingSettings from "./trackingSettings";

export default function Settings() {
    const { query, updateSettingsMutation } = useSettings();

    const { data: settingsState, error, isPending, isError } = query;
    if (isError) throw error;
    if (isPending) return <Spinner />;

    const { mutate: updateSettings, isPending: isSaving } = updateSettingsMutation;

    return (
        <>
            <div className="flex flex-col gap-2 px-3 py-2">
                <LanguageSettings />
                <FieldSeparator />
                <TrackingSettings />
                <FieldSeparator />
                <ToasterSettings />
                <FieldSeparator />
                <SettingToggleSection
                    id="hoverPreviewToggle"
                    legend={t("settings_hoverPreview_legend")}
                    description={t("settings_hoverPreview_description")}
                    label={t("settings_hoverPreview_enable")}
                    checked={settingsState.hoverPreviewEnabled}
                    disabled={isSaving}
                    onCheckedChange={(checked) => updateSettings({ hoverPreviewEnabled: checked })}
                />
                <FieldSeparator />
                <DownloadTrackingSettings />
                <FieldSeparator />
                <SettingToggleSection
                    id="advancedViewToggle"
                    legend={t("settings_advancedView_legend")}
                    description={t("settings_advancedView_description")}
                    label={t("settings_advancedView_enable")}
                    checked={settingsState.advancedView}
                    disabled={isSaving}
                    onCheckedChange={(checked) => updateSettings({ advancedView: checked })}
                />
            </div>

            <FieldSeparator />
            <SettingsFooter />
        </>
    );
}
