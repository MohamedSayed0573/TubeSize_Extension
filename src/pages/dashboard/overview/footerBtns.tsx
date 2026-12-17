import ClearUsageButton from "./clearUsageButton";
import { ExportToJsonBtn } from "./exportToJsonBtn";
import { ImportJson } from "./importJson";

export function FooterBtns({
    setError,
}: {
    setError: React.Dispatch<React.SetStateAction<Error | undefined>>;
}) {
    return (
        <div className="border-dash-border bg-dash-surface flex flex-wrap items-center justify-between gap-2 rounded-xl border p-2">
            <div className="flex flex-wrap items-center gap-2">
                <ExportToJsonBtn setError={setError} />
                <ImportJson setError={setError} />
            </div>
            <ClearUsageButton />
        </div>
    );
}
