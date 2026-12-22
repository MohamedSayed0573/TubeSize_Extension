import type { DateKey, UsageScope } from "@app-types/types";
import ButtonLink from "@components/buttonLink";
import { Button } from "@components/ui/button";
import { useCurrentDateKey } from "@hooks/useLiveDbQuery";
import { useSiteUsage } from "@hooks/useUsage";
import VideosTableSkeleton from "@pages/dashboard/platform/videosTableSkeleton";
import CustomDateRangePicker from "@pages/dashboard/shared/customDateRangePicker";
import DashboardHeader from "@pages/dashboard/shared/dashboardHeader";
import ScopeSelect from "@pages/dashboard/shared/scopeSelect";
import { getUsageNumber } from "@shared/domain/usageAggregation";
import {
    buildDatePath,
    buildScopePath,
    formatScopeParam,
    parseScopeParam,
} from "@shared/extension/routes";
import { shiftDateKey } from "@shared/utils/dateUtils";
import { formatDate } from "@shared/utils/format";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useLocation, useNavigate, useParams } from "react-router";

import { t } from "@/i18n/t";

import DashboardNotFound from "../shared/notFound";
import AllSitesTable from "./allSitesTable";
import PlatformCards from "./platformCards";

function getTitle(scope: UsageScope, today: DateKey): string {
    if (scope.type === "custom") return formatDate([scope.from, scope.to]);
    if (scope.type === "date") return formatDate(scope.date);
    switch (scope.range) {
        case "today": {
            return formatDate(today);
        }
        case "week": {
            return formatDate([shiftDateKey(today, -6), today]);
        }
        case "month": {
            return formatDate([shiftDateKey(today, -29), today]);
        }
        case "lifetime": {
            return t("dashboard_lifetime");
        }
    }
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
    // Keep table search/sort (`?q=&sort=`) while stepping between days.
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
            <h1 className="truncate">{title}</h1>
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
    title,
}: {
    scope: UsageScope;
    today: DateKey;
    title: string;
}) {
    if (scope.type === "date" || (scope.type === "range" && scope.range === "today")) {
        const activeDay = scope.type === "date" ? scope.date : today;
        return <DayNavigationHeader activeDay={activeDay} today={today} title={title} />;
    }

    if (scope.type === "custom") {
        return (
            <div className="flex flex-wrap items-center justify-center gap-2.5">
                <h1 className="truncate">{title}</h1>
                <CustomDateRangePicker initialFrom={scope.from} initialTo={scope.to} />
            </div>
        );
    }

    return <h1 className="truncate">{title}</h1>;
}

function ScopePageContent({ scope }: { scope: UsageScope }) {
    const today = useCurrentDateKey();
    const { data: usage, isPending } = useSiteUsage(scope);
    const navigate = useNavigate();
    const { search } = useLocation();

    if (isPending) return <VideosTableSkeleton />;

    const title = getTitle(scope, today);
    const changeScope = (next: UsageScope) => {
        void navigate({ pathname: buildScopePath(next), search });
    };

    return (
        <>
            <DashboardHeader
                titleContent={<ScopeTitleContent scope={scope} today={today} title={title} />}
                totalDataUsage={getUsageNumber(usage)}
            />
            <div className="flex flex-1 flex-col gap-1 bg-neutral-950/70 pt-1">
                <PlatformCards scope={scope} />
                <AllSitesTable
                    usage={usage}
                    pageResetKey={formatScopeParam(scope)}
                    filters={<ScopeSelect scope={scope} onScopeChange={changeScope} />}
                />
            </div>
        </>
    );
}

export default function ScopePage() {
    const { date } = useParams();
    const scope = parseScopeParam(date);

    if (!scope) return <DashboardNotFound />;

    return <ScopePageContent scope={scope} />;
}
