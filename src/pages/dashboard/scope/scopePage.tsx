import type { DateKey, UsageScope } from "@app-types/types";
import ButtonLink from "@components/buttonLink";
import { Button } from "@components/ui/button";
import { useCurrentDateKey } from "@hooks/useLiveDbQuery";
import { usePlatformTotals, useSiteUsage } from "@hooks/useUsage";
import VideosTableSkeleton from "@pages/dashboard/platform/videosTableSkeleton";
import CustomDateRangePicker from "@pages/dashboard/shared/customDateRangePicker";
import DashboardBody from "@pages/dashboard/shared/dashboardBody";
import DashboardHeader from "@pages/dashboard/shared/dashboardHeader";
import { getUsageNumber, sumUploadedBytes } from "@shared/domain/usageAggregation";
import {
    buildDatePath,
    buildScopePath,
    formatScopeParam,
    parseScopeParam,
} from "@shared/extension/routes";
import { getScopeDates, shiftDateKey } from "@shared/utils/dateUtils";
import { formatDate } from "@shared/utils/format";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useLocation, useNavigate, useParams } from "react-router";

import { t } from "@/i18n/t";

import DeleteDataButton from "../shared/deleteDataButton";
import DashboardNotFound from "../shared/notFound";
import AllSitesTable from "./allSitesTable";
import PlatformCards from "./platformCards";

function getTitle(scope: UsageScope, today: DateKey): string {
    const dates = getScopeDates(scope, today);
    if (!dates) return t("dashboard_lifetime");
    return formatDate(dates.from === dates.to ? dates.from : [dates.from, dates.to]);
}

function DayNavigationHeader({
    activeDay,
    today,
    title,
}: {
    activeDay: DateKey;
    today: DateKey;
    title: string;
}) {
    const { search } = useLocation();
    const prevDate = shiftDateKey(activeDay, -1);
    const nextDate = shiftDateKey(activeDay, 1);
    const canGoNext = activeDay < today;

    return (
        <nav aria-label={t("dashboard_dayNavigation")} className="flex items-center gap-2">
            <ButtonLink
                to={{ pathname: buildDatePath(prevDate), search }}
                variant="outline"
                size="icon-sm"
                aria-label={t("dashboard_previousDay")}
                title={formatDate(prevDate)}
            >
                <ChevronLeft className="size-4 rtl:rotate-180" />
            </ButtonLink>
            <h1 className="max-w-full truncate">{title}</h1>
            {canGoNext ? (
                <ButtonLink
                    to={{ pathname: buildDatePath(nextDate), search }}
                    variant="outline"
                    size="icon-sm"
                    aria-label={t("dashboard_nextDay")}
                    title={formatDate(nextDate)}
                >
                    <ChevronRight className="size-4 rtl:rotate-180" />
                </ButtonLink>
            ) : (
                <Button
                    variant="outline"
                    size="icon-sm"
                    disabled
                    aria-label={t("dashboard_nextDay")}
                >
                    <ChevronRight className="size-4 rtl:rotate-180" />
                </Button>
            )}
        </nav>
    );
}

function ScopeTitleContent({
    scope,
    today,
    onScopeChange,
}: {
    scope: UsageScope;
    today: DateKey;
    onScopeChange: (scope: UsageScope) => void;
}) {
    const title = getTitle(scope, today);
    const isSingleDay =
        scope.type === "date" || (scope.type === "range" && scope.range === "today");

    return (
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            {isSingleDay ? (
                <DayNavigationHeader
                    activeDay={scope.type === "date" ? scope.date : today}
                    today={today}
                    title={title}
                />
            ) : (
                <h1 className="max-w-full truncate">{title}</h1>
            )}
            <CustomDateRangePicker scope={scope} onScopeChange={onScopeChange} />
        </div>
    );
}

function DeleteDatesButton({
    from,
    to,
    isEmpty,
}: {
    from: DateKey;
    to: DateKey;
    isEmpty: boolean;
}) {
    const isSingleDay = from === to;

    return (
        <DeleteDataButton
            label={t("dashboard_deleteData")}
            warning={
                isSingleDay
                    ? t("dashboard_deleteDayWarning", [from])
                    : t("dashboard_deleteRangeWarning", [from, to])
            }
            deletion={{ type: "dates", from, to }}
            isEmpty={isEmpty}
        />
    );
}

function ScopePageContent({ scope }: { scope: UsageScope }) {
    const today = useCurrentDateKey();
    const { data: usage, isPending } = useSiteUsage(scope);
    const { data: platformTotals = [] } = usePlatformTotals(scope);
    const navigate = useNavigate();
    const { search } = useLocation();

    if (isPending) return <VideosTableSkeleton />;

    const totalDataUsage = getUsageNumber(usage);
    const dates = getScopeDates(scope, today);
    const changeScope = (next: UsageScope) => {
        void navigate({ pathname: buildScopePath(next), search });
    };

    return (
        <>
            <DashboardHeader
                titleContent={
                    <ScopeTitleContent scope={scope} today={today} onScopeChange={changeScope} />
                }
                totalDataUsage={totalDataUsage}
                uploadedBytes={sumUploadedBytes(usage)}
                actions={
                    dates && (
                        <DeleteDatesButton
                            from={dates.from}
                            to={dates.to}
                            isEmpty={totalDataUsage === 0 && platformTotals.length === 0}
                        />
                    )
                }
            />
            <DashboardBody className="gap-5">
                <PlatformCards scope={scope} totals={platformTotals} />
                <AllSitesTable usage={usage} pageResetKey={formatScopeParam(scope)} />
            </DashboardBody>
        </>
    );
}

export default function ScopePage() {
    const { date } = useParams();
    const scope = parseScopeParam(date);

    if (!scope) return <DashboardNotFound />;

    return <ScopePageContent scope={scope} />;
}
