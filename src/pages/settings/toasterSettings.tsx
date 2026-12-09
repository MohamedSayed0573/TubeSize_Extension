import { Slider } from "@components/ui/slider";
import useSettings from "@hooks/useSettings";
import CONFIG from "@shared/utils/constants";
import { cn } from "@shared/utils/utils";
import { useState } from "react";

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

export default function ToasterSettings() {
    const { query, updateSettingsMutation } = useSettings();
    const [draftThreshold, setDraftThreshold] = useState<number | null>(null);

    if (!query.data) return null;

    const { toasterThreshold, toasterEnabled: isToasterEnabled } = query.data;
    const threshold = draftThreshold ?? toasterThreshold;
    const { mutate: updateSettings, isPending } = updateSettingsMutation;

    return (
        <FieldSet>
            <FieldLegend>{t("settings_toaster_legend")}</FieldLegend>
            <FieldDescription className="text-xs text-zinc-400">
                {t("settings_toaster_description")}
            </FieldDescription>

            <FieldGroup
                className={cn(
                    "rounded-lg border border-white/5 bg-white/4 p-3 transition-all duration-300 hover:border-white/15 hover:bg-white/8",
                    !isToasterEnabled && "bg-white/1 opacity-60",
                )}
            >
                <Field orientation="horizontal">
                    <FieldLabel htmlFor="toasterThresholdToggle">
                        {t("settings_toaster_enable")}
                    </FieldLabel>
                    <Switch
                        id="toasterThresholdToggle"
                        className="cursor-pointer"
                        checked={isToasterEnabled}
                        disabled={isPending}
                        onCheckedChange={(checked) => {
                            updateSettings({ toasterEnabled: checked });
                        }}
                    />
                </Field>

                <Field className="gap-3.5">
                    <FieldLabel
                        className="text-xs font-medium whitespace-nowrap"
                        htmlFor="toasterThreshold"
                    >
                        {t("settings_toaster_usageLimit", [threshold])}
                    </FieldLabel>
                    <Slider
                        id="toasterThreshold"
                        value={threshold}
                        onValueChange={(value) => {
                            const next = Array.isArray(value) ? value[0] : value;
                            if (typeof next === "number") setDraftThreshold(next);
                        }}
                        onValueCommitted={(value) => {
                            const next = Array.isArray(value) ? value[0] : value;
                            if (typeof next !== "number") return;
                            setDraftThreshold(next);
                            updateSettings(
                                { toasterThreshold: next },
                                {
                                    onSettled: () => {
                                        setDraftThreshold((current) =>
                                            current === next ? null : current,
                                        );
                                    },
                                },
                            );
                        }}
                        max={CONFIG.TOASTER_THRESHOLD_MAX}
                        min={CONFIG.TOASTER_THRESHOLD_MIN}
                        step={CONFIG.TOASTER_THRESHOLD_STEP}
                        className={cn("w-full", !isToasterEnabled && "cursor-not-allowed")}
                        aria-label={t("settings_toaster_usageLimitAria")}
                        disabled={!isToasterEnabled}
                    />
                </Field>
            </FieldGroup>
        </FieldSet>
    );
}
