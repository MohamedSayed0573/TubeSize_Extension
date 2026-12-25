import { AlertDialogBasic } from "@components/alertDialogBasic";
import { requestClearUsage } from "@shared/domain/usageClient";

import { t } from "@/i18n/t";

import DisabledReason from "../shared/disabledReason";

export default function ClearUsageButton({ isEmpty }: { isEmpty: boolean }) {
    return (
        <DisabledReason reason={isEmpty ? t("dashboard_noUsage") : undefined}>
            <AlertDialogBasic
                descriptionText={t("dashboard_clearWarning")}
                buttonText={t("dashboard_clearAllUsage")}
                className="w-full"
                disabled={isEmpty}
                onConfirm={requestClearUsage}
            />
        </DisabledReason>
    );
}
