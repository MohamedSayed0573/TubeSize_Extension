import { Button } from "@components/ui/button";
import { exportSiteUsageJson } from "@shared/domain/usage";

import { t } from "@/i18n/t";

import DisabledReason from "../shared/disabledReason";
import { downloadBlob } from "./downloadBlob";

async function exportData() {
    const json = await exportSiteUsageJson();
    if (!json) return;

    downloadBlob(
        new Blob([json], { type: "application/json" }),
        `tubesize-${new Date().toISOString().split("T")[0]}.json`,
    );
}

export function ExportToJsonBtn({
    isEmpty,
    setError,
}: {
    isEmpty: boolean;
    setError: React.Dispatch<React.SetStateAction<Error | undefined>>;
}) {
    return (
        <DisabledReason reason={isEmpty ? t("dashboard_noUsageToExport") : undefined}>
            <Button
                variant="outline"
                className="w-full"
                disabled={isEmpty}
                onClick={() => {
                    exportData().catch((err: unknown) =>
                        setError(err instanceof Error ? err : new Error(String(err))),
                    );
                }}
            >
                {t("dashboard_exportJson")}
            </Button>
        </DisabledReason>
    );
}
