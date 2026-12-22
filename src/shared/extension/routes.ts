import type { DateKey, PlatformId, SiteKey, UsageRange, UsageScope } from "@app-types/types";
import CONFIG from "@shared/utils/constants";
import { isValidDateKey } from "@shared/utils/dateUtils";

type DashboardPath = `/${string}`;
type PopupPath = "/" | "/settings";

export type ExtensionPageTarget =
    | { page: "dashboard"; path?: DashboardPath }
    | { page: "popup"; path?: PopupPath };

export const DASHBOARD_ROUTES = {
    daily: "/daily",
    sites: "/sites",
} as const satisfies Record<string, DashboardPath>;

export const POPUP_ROUTES = {
    home: "/",
    settings: "/settings",
} as const satisfies Record<string, PopupPath>;

function isUsageRange(value: string): value is UsageRange {
    // eslint-disable-next-line unicorn/prefer-includes
    return CONFIG.RANGES.some((range) => range === value);
}

export function parseScopeParam(param: string | undefined): UsageScope | undefined {
    if (!param) return undefined;
    if (isUsageRange(param)) return { type: "range", range: param };
    if (isValidDateKey(param)) return { type: "date", date: param };

    const [from, to, ...rest] = param.split("..");
    if (
        rest.length === 0 &&
        from &&
        to &&
        isValidDateKey(from) &&
        isValidDateKey(to) &&
        from <= to
    ) {
        return { type: "custom", from, to };
    }
    return undefined;
}

/** Inverse of `parseScopeParam`: the route segment that selects `scope`. */
export function formatScopeParam(scope: UsageScope): string {
    switch (scope.type) {
        case "date": {
            return scope.date;
        }
        case "range": {
            return scope.range;
        }
        case "custom": {
            return `${scope.from}..${scope.to}`;
        }
    }
}

export function parseScopeSearch(searchParams: URLSearchParams): UsageScope {
    const date = searchParams.get("date");
    if (date && isValidDateKey(date)) return { type: "date", date };

    const from = searchParams.get("from");
    const to = searchParams.get("to");
    if (from && to && isValidDateKey(from) && isValidDateKey(to) && from <= to) {
        return { type: "custom", from, to };
    }

    const rangeParam = searchParams.get("range");
    if (rangeParam && isUsageRange(rangeParam)) return { type: "range", range: rangeParam };

    return { type: "range", range: "lifetime" };
}

const SCOPE_SEARCH_KEYS = ["date", "range", "from", "to"] as const;

/** Returns `params` with its scope keys (`date`, `range`, `from`/`to`) replaced by `scope`. */
export function withScopeSearch(params: URLSearchParams, scope: UsageScope): URLSearchParams {
    const next = new URLSearchParams(params);
    for (const key of SCOPE_SEARCH_KEYS) next.delete(key);
    if (scope.type === "date") {
        next.set("date", scope.date);
    } else if (scope.type === "custom") {
        next.set("from", scope.from);
        next.set("to", scope.to);
    } else {
        next.set("range", scope.range);
    }
    return next;
}

export function buildRangePath(range: UsageRange): DashboardPath {
    return `/${range}`;
}

export function buildDatePath(date: DateKey): DashboardPath {
    return `/${date}`;
}

export function buildScopePath(scope: UsageScope): DashboardPath {
    return `/${formatScopeParam(scope)}`;
}

export function buildSitePath(site: SiteKey): DashboardPath {
    return `/site/${encodeURIComponent(site)}`;
}

export function buildPlatformPath(platform: PlatformId, scope?: UsageScope): DashboardPath {
    if (!scope) return `/platform/${platform}`;
    return `/platform/${platform}?${withScopeSearch(new URLSearchParams(), scope).toString()}`;
}

export function buildExtensionPagePath(target: ExtensionPageTarget): string {
    if (target.page === "dashboard") {
        return `dashboard.html#${target.path ?? DASHBOARD_ROUTES.daily}`;
    }
    return `popup.html#${target.path ?? POPUP_ROUTES.home}`;
}
