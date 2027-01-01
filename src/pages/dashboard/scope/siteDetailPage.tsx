import { useCurrentDateKey } from "@hooks/useLiveDbQuery";
import { useSiteDailyUsage } from "@hooks/useUsage";
import DashboardBody from "@pages/dashboard/shared/dashboardBody";
import DashboardHeader from "@pages/dashboard/shared/dashboardHeader";
import DashboardNotFound from "@pages/dashboard/shared/notFound";
import NoUsageData from "@pages/dashboard/shared/noUsageData";
import { getSiteKey } from "@shared/domain/domain";
import { cn } from "@shared/utils/utils";
import { useParams } from "react-router";

import { t } from "@/i18n/t";

import DeleteDataButton from "../shared/deleteDataButton";
import DailyUsageTable from "./dailyUsageTable";
import DashboardSiteIcon from "./dashboardSiteIcon";

// The daily table has only three short columns, so the usual page width would leave it mostly empty.
const PAGE_WIDTH_CLASS = "max-w-3xl";

function SiteDetailContent({ siteName }: { siteName: string }) {
    const today = useCurrentDateKey();
    const targetSite = getSiteKey(siteName);
    const { data: report, isPending } = useSiteDailyUsage(targetSite);

    if (isPending) return;

    const isEmpty = report.totalBytes === 0;

    return (
        <>
            <DashboardHeader
                title={siteName}
                leading={<DashboardSiteIcon origin={report.origin} size="md" />}
                totalDataUsage={report.totalBytes}
                contentClassName={PAGE_WIDTH_CLASS}
                actions={
                    <DeleteDataButton
                        label={t("dashboard_deleteData")}
                        warning={t("dashboard_deleteSiteWarning", [targetSite])}
                        deletion={{ type: "site", siteKey: targetSite }}
                        isEmpty={isEmpty}
                    />
                }
            />
            <DashboardBody className={cn(PAGE_WIDTH_CLASS, isEmpty && "flex-1")}>
                {isEmpty ? (
                    <NoUsageData />
                ) : (
                    <DailyUsageTable
                        key={targetSite}
                        usage={report.days}
                        totalUsage={report.totalBytes}
                        today={today}
                    />
                )}
            </DashboardBody>
        </>
    );
}

export default function SiteDetailPage() {
    const { siteName } = useParams();

    if (!siteName) return <DashboardNotFound />;

    return <SiteDetailContent siteName={siteName} />;
}
