import useLanguage from "@hooks/useLanguage";
import { useMutation } from "@tanstack/react-query";

import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { t } from "@/i18n/t";

import { SettingRow } from "./settingRow";
import { SETTINGS_FOCUS_RING } from "./settingsA11y";

export function LanguageSettings() {
    const { language, changeLanguage } = useLanguage();
    const { mutate, isPending, isError } = useMutation({ mutationFn: changeLanguage });

    return (
        <SettingRow
            controlId="language-select"
            title={t("settings_language_label")}
            control={
                <Select
                    value={language}
                    disabled={isPending}
                    items={[
                        { value: "en", label: "English" },
                        { value: "ar", label: "العربية" },
                    ]}
                    onValueChange={(value) => {
                        if (value === "en" || value === "ar") mutate(value);
                    }}
                >
                    <SelectTrigger
                        id="language-select"
                        className={`w-28 shrink-0 cursor-pointer text-[13px] ${SETTINGS_FOCUS_RING}`}
                        aria-label={t("settings_language_label")}
                    >
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="en">
                            <span lang="en">English</span>
                        </SelectItem>
                        <SelectItem value="ar">
                            <span lang="ar">العربية</span>
                        </SelectItem>
                    </SelectContent>
                </Select>
            }
        >
            {isError && (
                <p role="alert" className="text-[11.5px] leading-snug text-red-300">
                    {t("settings_language_saveError")}
                </p>
            )}
        </SettingRow>
    );
}
