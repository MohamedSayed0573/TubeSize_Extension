import { AlertDialogBasic } from "@components/alertDialogBasic";
import { Button } from "@components/ui/button";
import { requestFillSampleUsage } from "@shared/domain/usageClient";

const LABEL = "Fill sample data (dev)";

export function FillSampleUsageButton({
    hasUsage,
    setError,
}: {
    hasUsage: boolean;
    setError: React.Dispatch<React.SetStateAction<Error | undefined>>;
}) {
    const fill = () => {
        setError(undefined);
        requestFillSampleUsage().catch((err: unknown) => {
            setError(err instanceof Error ? err : new Error(String(err)));
        });
    };

    if (!hasUsage) {
        return (
            <Button variant="outline" className="w-full" onClick={fill}>
                {LABEL}
            </Button>
        );
    }

    return (
        <AlertDialogBasic
            descriptionText="This replaces all your usage data with 90 days of sample data."
            buttonText={LABEL}
            className="w-full"
            onConfirm={fill}
        />
    );
}
