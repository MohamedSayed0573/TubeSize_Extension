import type { SiteUsage } from "@/db";

import ClearUsageButton from "./clearUsageButton";
import { ExportPngBtn } from "./exportPngBtn";
import { ExportToJsonBtn } from "./exportToJsonBtn";
import { ImportJson } from "./importJson";

export function FooterBtns({
    usage,
    setError,
}: {
    usage: SiteUsage[];
    setError: React.Dispatch<React.SetStateAction<Error | undefined>>;
}) {
    return (
        <div className="mt-2.5 flex items-center gap-1">
            <div className="flex-3">
                <ClearUsageButton />
            </div>
            <div className="flex-1">
                <ExportPngBtn usage={usage} setError={setError} />
            </div>
            <div className="flex-1">
                <ExportToJsonBtn setError={setError} />
            </div>
            <div className="flex-1">
                <ImportJson setError={setError} />
            </div>
        </div>
    );
}
