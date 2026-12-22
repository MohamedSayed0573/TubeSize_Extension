import type { UsageRange, UsageScope } from "@app-types/types";
import { formatScopeParam, parseScopeParam } from "@shared/extension/routes";
import CONFIG from "@shared/utils/constants";
import { formatDate } from "@shared/utils/format";

import { t, type MessageKey } from "@/i18n/t";

import { ToolbarSelect } from "./tableToolbar";

const RANGE_LABELS: Record<UsageRange, MessageKey> = {
    today: "dashboard_today",
    week: "dashboard_week",
    month: "dashboard_month",
    lifetime: "dashboard_lifetime",
};

export default function ScopeSelect({
    scope,
    onScopeChange,
}: {
    scope: UsageScope;
    onScopeChange: (scope: UsageScope) => void;
}) {
    const options = CONFIG.RANGES.map((range) => ({ value: range, label: t(RANGE_LABELS[range]) }));
    // A single day or custom range is not one of the presets, so list it as the current choice.
    const currentOption =
        scope.type === "range"
            ? []
            : [
                  {
                      value: formatScopeParam(scope),
                      label: formatDate(
                          scope.type === "date" ? scope.date : [scope.from, scope.to],
                      ),
                  },
              ];

    return (
        <ToolbarSelect<string>
            label={t("dashboard_filter_range")}
            value={formatScopeParam(scope)}
            options={[...currentOption, ...options]}
            onValueChange={(value) => {
                const next = parseScopeParam(value);
                if (next) onScopeChange(next);
            }}
        />
    );
}
