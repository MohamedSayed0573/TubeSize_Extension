import { useSiteDailyUsage } from "@hooks/useUsage";
import DashboardHeader from "@pages/dashboard/shared/dashboardHeader";
import DashboardNotFound from "@pages/dashboard/shared/notFound";
import NoUsageData from "@pages/dashboard/shared/noUsageData";
import { getSiteKey } from "@shared/domain/domain";
import { useParams } from "react-router";

import DailyUsageTable from "./dailyUsageTable";

function SiteDetailContent({ siteName }: { siteName: string }) {
    const targetSite = getSiteKey(siteName);
    const { data: report, isPending } = useSiteDailyUsage(targetSite);

    if (isPending) return;

    if (report.totalBytes === 0) {
        return (
            <>
                <DashboardHeader title={siteName} totalDataUsage={0} />
                <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-6 py-6">
                    <NoUsageData />
                </div>
            </>
        );
    }

    return (
        <>
            <DashboardHeader title={siteName} totalDataUsage={report.totalBytes} />
            <div className="mx-auto flex w-full max-w-6xl flex-col px-6 py-6">
                <DailyUsageTable
                    key={targetSite}
                    usage={report.days}
                    totalUsage={report.totalBytes}
                />
            </div>
        </>
    );
}

export default function SiteDetailPage() {
    const { siteName } = useParams();

    if (!siteName) return <DashboardNotFound />;

    return <SiteDetailContent siteName={siteName} />;
}
