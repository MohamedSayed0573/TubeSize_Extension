import { useSiteDailyUsage } from "@hooks/useUsage";
import DashboardBody from "@pages/dashboard/shared/dashboardBody";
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
                <DashboardBody className="flex-1">
                    <NoUsageData />
                </DashboardBody>
            </>
        );
    }

    return (
        <>
            <DashboardHeader title={siteName} totalDataUsage={report.totalBytes} />
            <DashboardBody>
                <DailyUsageTable
                    key={targetSite}
                    usage={report.days}
                    totalUsage={report.totalBytes}
                />
            </DashboardBody>
        </>
    );
}

export default function SiteDetailPage() {
    const { siteName } = useParams();

    if (!siteName) return <DashboardNotFound />;

    return <SiteDetailContent siteName={siteName} />;
}
