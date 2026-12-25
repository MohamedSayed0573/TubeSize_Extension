import { AppFooter } from "@components/appFooter";
import Spinner from "@components/spinner";
import useSettings from "@hooks/useSettings";
import ToasterSettings from "@pages/settings/toasterSettings";

import { t } from "@/i18n/t";

import DownloadTrackingSettings from "./downloadTrackingSettings";
import { LanguageSettings } from "./langSettings";
import RetentionSettings from "./retentionSettings";
import { SettingSwitchRow, SettingsSection } from "./settingRow";
import TrackingSettings from "./trackingSettings";

export default function Settings() {
    const { query, updateSettingsMutation } = useSettings();

    const { data: settingsState, error, isPending, isError } = query;
    if (isError) throw error;
    if (isPending) return <Spinner />;

    const { mutate: updateSettings, isPending: isSaving } = updateSettingsMutation;

    return (
        <>
            <div className="flex flex-col gap-3 p-3">
                <SettingsSection id="settings-usage" title={t("settings_group_usage")}>
                    <TrackingSettings />
                    <DownloadTrackingSettings />
                    <RetentionSettings />
                </SettingsSection>

                <SettingsSection id="settings-video" title={t("settings_group_video")}>
                    <ToasterSettings />
                    <SettingSwitchRow
                        id="hoverPreviewToggle"
                        title={t("settings_hoverPreview_enable")}
                        description={t("settings_hoverPreview_description")}
                        checked={settingsState.hoverPreviewEnabled}
                        disabled={isSaving}
                        onCheckedChange={(checked) =>
                            updateSettings({ hoverPreviewEnabled: checked })
                        }
                    />
                </SettingsSection>

                <SettingsSection id="settings-general" title={t("settings_group_general")}>
                    <LanguageSettings />
                    <SettingSwitchRow
                        id="advancedViewToggle"
                        title={t("settings_advancedView_enable")}
                        description={t("settings_advancedView_description")}
                        checked={settingsState.advancedView}
                        disabled={isSaving}
                        onCheckedChange={(checked) => updateSettings({ advancedView: checked })}
                    />
                </SettingsSection>
            </div>

            <AppFooter compact />
        </>
    );
}
