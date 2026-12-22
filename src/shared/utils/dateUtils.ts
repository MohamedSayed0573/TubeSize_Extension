import type { DateKey, UsageScope } from "@app-types/types";

export function getLastNDays(n: number): DateKey[] {
    const lastNDays: DateKey[] = [];
    for (let i = 0; i < n; i++) {
        const date = new Date();
        date.setDate(date.getDate() - i);
        lastNDays.push(getDateKey(date));
    }
    return lastNDays;
}

export function getDateKey(date?: Date): DateKey {
    // en-CA formats as YYYY-MM-DD
    const formatted = new Intl.DateTimeFormat("en-CA").format(date ?? new Date());
    if (!isValidDateKey(formatted)) {
        throw new Error(`Invalid formatted date key: ${formatted}`);
    }
    return formatted;
}

export function parseDateKey(dateKey: DateKey): Date {
    const d = new Date(`${dateKey}T00:00:00`);
    return Number.isNaN(d.getTime()) ? new Date(dateKey) : d;
}

export function isValidDateKey(value: string): value is DateKey {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return false;
    }

    const [year, month, day] = value.split("-").map(Number);

    const date = new Date(`${value}T00:00:00`);
    if (Number.isNaN(date.getTime())) {
        return false;
    }

    // If value is 2022-02-34, new Date() will normalize them instead of rejecting them. So we need to check manually
    return date.getFullYear() === year && date.getMonth() + 1 === month && date.getDate() === day;
}

const MIDNIGHT_ROLLOVER_BUFFER_MS = 1_000;

export function getNextLocalMidnightMs(now: Date = new Date()): number {
    const todayKey = getDateKey(now);
    const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
    let targetMs = nextMidnight.getTime() + MIDNIGHT_ROLLOVER_BUFFER_MS;

    while (targetMs <= now.getTime() || getDateKey(new Date(targetMs)) === todayKey) {
        targetMs += 60_000;
    }

    return targetMs;
}

export function toDateKey(value: string): DateKey | undefined {
    return isValidDateKey(value) ? value : undefined;
}

const MS_PER_DAY = 86_400_000;

export function shiftDateKey(dateKey: DateKey, deltaDays: number): DateKey {
    const date = parseDateKey(dateKey);
    date.setDate(date.getDate() + deltaDays);
    return getDateKey(date);
}

/** First and last day covered by `scope`, or `undefined` for lifetime. */
export function getScopeDates(
    scope: UsageScope,
    today: DateKey,
): { from: DateKey; to: DateKey } | undefined {
    if (scope.type === "date") return { from: scope.date, to: scope.date };
    if (scope.type === "custom") return { from: scope.from, to: scope.to };
    switch (scope.range) {
        case "today": {
            return { from: today, to: today };
        }
        case "week": {
            return { from: shiftDateKey(today, -6), to: today };
        }
        case "month": {
            return { from: shiftDateKey(today, -29), to: today };
        }
        case "lifetime": {
            return undefined;
        }
    }
}

export function countDaysInclusive(from: DateKey, to: DateKey): number {
    if (from > to) return 0;
    const [fromYear, fromMonth, fromDay] = from.split("-").map(Number);
    const [toYear, toMonth, toDay] = to.split("-").map(Number);
    const diffMs =
        Date.UTC(toYear!, toMonth! - 1, toDay) - Date.UTC(fromYear!, fromMonth! - 1, fromDay);
    return Math.round(diffMs / MS_PER_DAY) + 1;
}

export function getCurrentMonthStart(today: DateKey): DateKey {
    const date = parseDateKey(today);
    date.setDate(1);
    return getDateKey(date);
}

export function getLastCalendarMonthRange(today: DateKey): { from: DateKey; to: DateKey } {
    const date = parseDateKey(today);
    const year = date.getFullYear();
    const month = date.getMonth();
    return {
        from: getDateKey(new Date(year, month - 1, 1)),
        to: getDateKey(new Date(year, month, 0)),
    };
}
