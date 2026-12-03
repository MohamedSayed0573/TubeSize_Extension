import type { ExcludedSite, SettingsMap } from "@app-types/types";
import useSettings from "@hooks/useSettings";
import CONFIG from "@lib/constants";
import { parseExcludedSite } from "@lib/trackingPolicy";
import { X } from "lucide-react";
import { type FormEvent, useState } from "react";

import { Button } from "@/components/ui/button";
import {
    Field,
    FieldDescription,
    FieldGroup,
    FieldLabel,
    FieldLegend,
    FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { t } from "@/i18n/t";

export default function TrackingSettings({ settingsState }: { settingsState: SettingsMap }) {
    const [siteInput, setSiteInput] = useState("");
    const [errorMessage, setErrorMessage] = useState<string | null>(null);

    const { updateSettingsMutation } = useSettings();
    const { mutate: updateSettings, isPending } = updateSettingsMutation;

    const handleAddSite = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();

        const parsed = parseExcludedSite(siteInput);
        if (!parsed) {
            setErrorMessage(t("settings_tracking_excludedSites_errorInvalid"));
            return;
        }

        if (settingsState.excludedSites.includes(parsed)) {
            setErrorMessage(t("settings_tracking_excludedSites_errorDuplicate", [parsed]));
            return;
        }

        if (settingsState.excludedSites.length >= CONFIG.MAX_EXCLUDED_SITES) {
            setErrorMessage(
                t("settings_tracking_excludedSites_errorLimit", [CONFIG.MAX_EXCLUDED_SITES]),
            );
            return;
        }

        setErrorMessage(null);
        updateSettings(
            { excludedSites: [...settingsState.excludedSites, parsed] },
            {
                onSuccess: () => {
                    setSiteInput("");
                },
            },
        );
    };

    const handleRemoveSite = (site: ExcludedSite) => {
        setErrorMessage(null);
        updateSettings({
            excludedSites: settingsState.excludedSites.filter((entry) => entry !== site),
        });
    };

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
                        checked={settingsState.trackingEnabled}
                        disabled={isPending}
                        onCheckedChange={(checked) => {
                            updateSettings({ trackingEnabled: checked });
                        }}
                    />
                </Field>

                <Field orientation="horizontal">
                    <div className="flex flex-col gap-0.5">
                        <FieldLabel htmlFor="excludeLocalAddressesToggle">
                            {t("settings_tracking_excludeLocal")}
                        </FieldLabel>
                        <p className="text-[11px] leading-snug text-zinc-400">
                            {t("settings_tracking_excludeLocalHint")}
                        </p>
                    </div>
                    <Switch
                        id="excludeLocalAddressesToggle"
                        className="cursor-pointer"
                        checked={settingsState.excludeLocalAddresses}
                        disabled={isPending}
                        onCheckedChange={(checked) => {
                            updateSettings({ excludeLocalAddresses: checked });
                        }}
                    />
                </Field>
            </FieldGroup>

            <FieldGroup className="gap-2.5 rounded-lg border border-white/5 bg-white/4 p-3 transition-all duration-300 hover:border-white/15 hover:bg-white/8">
                <Field>
                    <FieldLabel htmlFor="excludedSiteInput">
                        {t("settings_tracking_excludedSites_label")}
                    </FieldLabel>

                    <form className="flex items-center gap-1.5" onSubmit={handleAddSite}>
                        <Input
                            id="excludedSiteInput"
                            dir="ltr"
                            value={siteInput}
                            disabled={isPending}
                            placeholder={t("settings_tracking_excludedSites_placeholder")}
                            aria-invalid={errorMessage !== null}
                            onChange={(event) => {
                                setSiteInput(event.target.value);
                                if (errorMessage !== null) setErrorMessage(null);
                            }}
                            className="h-7 text-xs"
                        />
                        <Button
                            type="submit"
                            size="sm"
                            variant="secondary"
                            disabled={isPending}
                            className="cursor-pointer"
                        >
                            {t("settings_tracking_excludedSites_add")}
                        </Button>
                    </form>

                    {errorMessage && (
                        <p role="alert" className="text-[11px] text-red-400">
                            {errorMessage}
                        </p>
                    )}

                    {settingsState.excludedSites.length === 0 ? (
                        <p className="text-[11px] text-zinc-400">
                            {t("settings_tracking_excludedSites_empty")}
                        </p>
                    ) : (
                        <ul className="flex max-h-36 flex-col gap-1 overflow-y-auto">
                            {settingsState.excludedSites.map((site) => (
                                <li
                                    key={site}
                                    className="flex items-center justify-between gap-2 rounded-md border border-white/8 bg-white/4 px-2 py-1"
                                >
                                    <span
                                        dir="ltr"
                                        className="truncate font-mono text-[11px] text-zinc-200"
                                    >
                                        {site}
                                    </span>
                                    <button
                                        type="button"
                                        disabled={isPending}
                                        aria-label={t(
                                            "settings_tracking_excludedSites_removeAria",
                                            [site],
                                        )}
                                        onClick={() => {
                                            handleRemoveSite(site);
                                        }}
                                        className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-zinc-400 transition-colors hover:bg-white/10 hover:text-zinc-100 disabled:pointer-events-none disabled:opacity-50"
                                    >
                                        <X className="size-3" aria-hidden="true" />
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </Field>
            </FieldGroup>
        </FieldSet>
    );
}
