import { AlertDialogBasic } from "@components/alertDialogBasic";
import { requestClearUsage } from "@shared/domain/usageClient";
import { useState } from "react";

import { t } from "@/i18n/t";

import DisabledReason from "../shared/disabledReason";

export default function ClearUsageButton({ isEmpty }: { isEmpty: boolean }) {
    const [isClearingPending, setIsClearingPending] = useState(false);

    const clearUsage = () => {
        setIsClearingPending(true);
        void requestClearUsage()
            .catch((err: unknown) => {
                console.error("Failed to clear usage data:", err);
            })
            .finally(() => {
                setIsClearingPending(false);
            });
    };

    return (
        <DisabledReason reason={isEmpty ? t("dashboard_noUsage") : undefined}>
            <AlertDialogBasic
                descriptionText={t("dashboard_clearWarning")}
                buttonText={t("dashboard_clearAllUsage")}
                className="w-full"
                disabled={isEmpty || isClearingPending}
                onConfirm={clearUsage}
            />
        </DisabledReason>
    );
}
