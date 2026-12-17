import { Button } from "@components/ui/button";
import { exportSiteUsageJson } from "@shared/domain/usage";

import { t } from "@/i18n/t";

import { downloadBlob } from "./downloadBlob";

export function ExportToJsonBtn({
    setError,
}: {
    setError: React.Dispatch<React.SetStateAction<Error | undefined>>;
}) {
    async function exportData() {
        const json = await exportSiteUsageJson();
        if (!json) return setError(new Error(t("dashboard_noUsageToExport")));

        downloadBlob(
            new Blob([json], { type: "application/json" }),
            `tubesize-${new Date().toISOString().split("T")[0]}.json`,
        );
    }

    return (
        <Button
            variant="outline"
            className="w-full"
            onClick={() => {
                exportData().catch((err: unknown) =>
                    setError(err instanceof Error ? err : new Error(String(err))),
                );
            }}
        >
            {t("dashboard_exportJson")}
        </Button>
    );
}
