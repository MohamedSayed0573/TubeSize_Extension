import { AlertDestructive } from "@components/alertDestructive";
import { useSiteUsage } from "@hooks/useUsage";
import { useState } from "react";

import { UsageChartSection } from "./chartSection";
import { DashboardSkeleton } from "./dashboardSkeleton";
import { FooterBtns } from "./footerBtns";
import { StatsRow } from "./statsRow";

export default function Dashboard({ chart }: { chart: "daily" | "sites" }) {
    const { data: usage, isPending } = useSiteUsage();
    const [btnError, setError] = useState<Error>();

    if (isPending) return <DashboardSkeleton />;

    return (
        <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 px-6 py-6">
            {btnError && (
                <AlertDestructive title={btnError.message} onClose={() => setError(undefined)} />
            )}
            <StatsRow usage={usage} />
            <UsageChartSection chart={chart} usage={usage} />
            <FooterBtns setError={setError} />
        </div>
    );
}
