import type { RetentionDays } from "@app-types/types";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@components/ui/alertDialog";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@components/ui/select";
import useRetentionPolicy from "@hooks/useRetentionPolicy";
import CONFIG from "@shared/utils/constants";
import { useState } from "react";

import { t } from "@/i18n/t";

import { SettingRow } from "./settingRow";
import { SETTINGS_FOCUS_RING, settingDescriptionId } from "./settingsA11y";

const CONTROL_ID = "retention-select";

export default function RetentionSettings() {
    const { query, updateMutation } = useRetentionPolicy();
    const [pendingDays, setPendingDays] = useState<RetentionDays>(CONFIG.RETENTION_DAYS[0]);
    const [isConfirming, setIsConfirming] = useState(false);

    const currentDays = query.data;
    if (currentDays === undefined) return null;

    const { mutate: updateRetention, isPending, isError } = updateMutation;

    const choose = (days: RetentionDays | null) => {
        // Until the save ends, `currentDays` is stale, so choosing Never and then a period could turn deletion on without asking. Disabling the select instead would drop keyboard focus.
        if (isPending) return;
        const deletesMore = days !== null && (currentDays === null || days < currentDays);
        if (!deletesMore) {
            updateRetention(days);
            return;
        }
        setPendingDays(days);
        setIsConfirming(true);
    };

    return (
        <SettingRow
            controlId={CONTROL_ID}
            title={t("settings_retention_label")}
            description={t("settings_retention_description")}
            control={
                <Select<RetentionDays | null>
                    value={currentDays}
                    items={[
                        { value: null, label: t("settings_retention_never") },
                        ...CONFIG.RETENTION_DAYS.map((days) => ({
                            value: days,
                            label: t("settings_retention_days", [days]),
                        })),
                    ]}
                    onValueChange={choose}
                >
                    <SelectTrigger
                        id={CONTROL_ID}
                        className={`data-placeholder:text-foreground w-32 shrink-0 cursor-pointer text-[13px] ${SETTINGS_FOCUS_RING}`}
                        aria-label={t("settings_retention_label")}
                        aria-describedby={settingDescriptionId(CONTROL_ID)}
                    >
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value={null}>{t("settings_retention_never")}</SelectItem>
                        {CONFIG.RETENTION_DAYS.map((days) => (
                            <SelectItem key={days} value={days}>
                                {t("settings_retention_days", [days])}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            }
        >
            {isError && (
                <p role="alert" className="text-[11.5px] leading-snug text-red-300">
                    {t("settings_retention_saveError")}
                </p>
            )}
            <AlertDialog open={isConfirming} onOpenChange={setIsConfirming}>
                <AlertDialogContent size="sm" className="w-[calc(100%-1.5rem)]">
                    <AlertDialogHeader>
                        <AlertDialogTitle>{t("common_areYouSure")}</AlertDialogTitle>
                        <AlertDialogDescription>
                            {t("settings_retention_warning", [pendingDays])}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>{t("common_cancel")}</AlertDialogCancel>
                        <AlertDialogAction
                            variant="destructive"
                            onClick={() => updateRetention(pendingDays)}
                        >
                            {t("common_delete")}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </SettingRow>
    );
}
