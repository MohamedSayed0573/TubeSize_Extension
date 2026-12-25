import { AlertDialogBasic } from "@components/alertDialogBasic";
import { Button } from "@components/ui/button";
import useRetentionPolicy from "@hooks/useRetentionPolicy";
import { useSiteUsage } from "@hooks/useUsage";
import { requestImportUsage } from "@shared/domain/usageClient";

import { t } from "@/i18n/t";

function toError(err: unknown): Error {
    return err instanceof Error ? err : new Error(String(err));
}

function importJson(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = ".json";

        input.click();

        input.addEventListener("change", () => {
            const file = input.files?.item(0);
            if (!file) return;
            file.text()
                .then(async (textFile) => {
                    await requestImportUsage(textFile);
                    return resolve();
                })
                .catch((err: unknown) => {
                    return reject(toError(err));
                });
        });
    });
}

export function ImportJson({
    setError,
}: {
    setError: React.Dispatch<React.SetStateAction<Error | undefined>>;
}) {
    const handleImport = () => {
        setError(undefined);
        importJson().catch((err: unknown) => {
            console.error(err);
            setError(toError(err));
        });
    };

    const { data: siteUsage } = useSiteUsage();

    const retentionDays = useRetentionPolicy().query.data;

    const warnings: string[] = [];
    if (retentionDays) warnings.push(t("dashboard_importRetentionWarning", [retentionDays]));
    if (siteUsage && siteUsage.length > 0) warnings.push(t("dashboard_importWarning"));

    if (warnings.length === 0)
        return (
            <Button variant="outline" onClick={handleImport} className="w-full">
                {t("dashboard_importJson")}
            </Button>
        );

    return (
        <AlertDialogBasic
            descriptionText={warnings.join(" ")}
            buttonText={t("dashboard_importJson")}
            className="w-full"
            onConfirm={handleImport}
        />
    );
}
