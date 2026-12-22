import type { DateKey, UsageScope } from "@app-types/types";
import { getDateKey } from "@shared/utils/dateUtils";
import { useLiveQuery } from "dexie-react-hooks";
import { useEffect, useState } from "react";

const PENDING = Symbol("liveQueryPending");

export type LiveQueryResult<T> =
    | { data: undefined; isPending: true }
    | { data: T; isPending: false };

/**
 * Returns today's local `DateKey` and updates when a backgrounded tab becomes
 * visible on a new calendar day.
 */
export function useCurrentDateKey(): DateKey {
    const [today, setToday] = useState<DateKey>(() => getDateKey());

    useEffect(() => {
        const onVisibilityChange = () => {
            if (document.visibilityState === "visible") {
                const next = getDateKey();
                setToday((prev) => (prev === next ? prev : next));
            }
        };

        document.addEventListener("visibilitychange", onVisibilityChange);
        return () => {
            document.removeEventListener("visibilitychange", onVisibilityChange);
        };
    }, []);

    return today;
}

export function scopeDepKey(scope: UsageScope | undefined, today?: DateKey): string {
    if (!scope) return "all";
    if (scope.type === "date") return `date:${scope.date}`;
    if (scope.type === "custom") return `custom:${scope.from}..${scope.to}`;
    if (scope.range === "lifetime") return "range:lifetime";
    return today ? `range:${scope.range}:${today}` : `range:${scope.range}`;
}

/**
 * Reactive Dexie query wrapper with a uniform `{ data, isPending }` contract.
 * Query errors are rethrown by `useLiveQuery` to the nearest route error boundary.
 */
export function useLiveDbQuery<T>(
    querier: () => Promise<T> | T,
    deps: readonly unknown[] = [],
): LiveQueryResult<T> {
    const result = useLiveQuery<T, typeof PENDING>(async () => await querier(), [...deps], PENDING);
    if (result === PENDING) {
        return { data: undefined, isPending: true };
    }
    return { data: result, isPending: false };
}
