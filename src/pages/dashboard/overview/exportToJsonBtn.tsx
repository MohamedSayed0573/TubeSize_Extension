import type { DateKey } from "@app-types/types";
import { Button } from "@components/ui/button";
import { useCurrentDateKey } from "@hooks/useLiveDbQuery";
import { exportSiteUsageJson } from "@shared/domain/usage";

import { t } from "@/i18n/t";

import DisabledReason from "../shared/disabledReason";
import { downloadBlob } from "./downloadBlob";

async function exportData(today: DateKey) {
    const json = await exportSiteUsageJson();
    if (!json) return;

    downloadBlob(new Blob([json], { type: "application/json" }), `tubesize-${today}.json`);
}

export function ExportToJsonBtn({
    isEmpty,
    setError,
}: {
    isEmpty: boolean;
    setError: React.Dispatch<React.SetStateAction<Error | undefined>>;
}) {
    const today = useCurrentDateKey();

    return (
        <DisabledReason reason={isEmpty ? t("dashboard_noUsageToExport") : undefined}>
            <Button
                variant="outline"
                className="w-full"
                disabled={isEmpty}
                onClick={() => {
                    exportData(today).catch((err: unknown) =>
                        setError(err instanceof Error ? err : new Error(String(err))),
                    );
                }}
            >
                {t("dashboard_exportJson")}
            </Button>
        </DisabledReason>
    );
}
