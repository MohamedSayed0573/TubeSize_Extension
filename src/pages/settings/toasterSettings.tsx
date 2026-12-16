import { Slider } from "@components/ui/slider";
import useSettings from "@hooks/useSettings";
import CONFIG from "@shared/utils/constants";
import { cn } from "@shared/utils/utils";
import { useState } from "react";

import { t } from "@/i18n/t";

import { SettingSwitchRow } from "./settingRow";

export default function ToasterSettings() {
    const { query, updateSettingsMutation } = useSettings();
    const [draftThreshold, setDraftThreshold] = useState<number | null>(null);

    if (!query.data) return null;

    const { toasterThreshold, toasterEnabled: isToasterEnabled } = query.data;
    const threshold = draftThreshold ?? toasterThreshold;
    const { mutate: updateSettings, isPending } = updateSettingsMutation;

    return (
        <SettingSwitchRow
            id="toasterThresholdToggle"
            title={t("settings_toaster_enable")}
            description={t("settings_toaster_description")}
            checked={isToasterEnabled}
            disabled={isPending}
            onCheckedChange={(checked) => {
                updateSettings({ toasterEnabled: checked });
            }}
        >
            <div
                data-disabled={isToasterEnabled ? undefined : "true"}
                className={cn(
                    "flex flex-col gap-2 rounded-lg border border-white/6 bg-black/20 px-2.5 pt-1.5 pb-1 transition-opacity",
                    !isToasterEnabled && "opacity-50",
                )}
            >
                <div className="flex items-baseline justify-between gap-2">
                    <span id="toasterThreshold-label" className="text-xs text-zinc-300">
                        {t("settings_toaster_usageLimitAria")}
                    </span>
                    <output
                        htmlFor="toasterThreshold"
                        aria-live="off"
                        className="text-xs font-semibold text-zinc-50 tabular-nums"
                    >
                        {t("settings_toaster_limitValue", [threshold])}
                    </output>
                </div>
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
                    aria-labelledby="toasterThreshold-label"
                    getAriaLabel={() => t("settings_toaster_usageLimitAria")}
                    getAriaValueText={(_formatted, value) =>
                        t("settings_toaster_limitValue", [value])
                    }
                    disabled={!isToasterEnabled}
                />
                <div
                    aria-hidden="true"
                    className="flex justify-between text-[10.5px] text-zinc-400 tabular-nums"
                >
                    <span>{CONFIG.TOASTER_THRESHOLD_MIN}</span>
                    <span>{CONFIG.TOASTER_THRESHOLD_MAX}</span>
                </div>
            </div>
        </SettingSwitchRow>
    );
}
