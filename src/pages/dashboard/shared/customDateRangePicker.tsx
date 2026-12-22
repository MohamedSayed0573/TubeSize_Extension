import type { DateKey, UsageScope } from "@app-types/types";
import { Button } from "@components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@components/ui/popover";
import { useCurrentDateKey } from "@hooks/useLiveDbQuery";
import { buildScopePath } from "@shared/extension/routes";
import {
    countDaysInclusive,
    getCurrentMonthStart,
    getLastCalendarMonthRange,
    shiftDateKey,
    toDateKey,
} from "@shared/utils/dateUtils";
import { CalendarRange } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { useLocation, useNavigate } from "react-router";

import { t, tPlural } from "@/i18n/t";

interface CustomDateRangePickerProps {
    initialFrom?: DateKey;
    initialTo?: DateKey;
}

export default function CustomDateRangePicker({
    initialFrom,
    initialTo,
}: CustomDateRangePickerProps) {
    const today = useCurrentDateKey();
    const navigate = useNavigate();
    const { search } = useLocation();
    const fromId = useId();
    const toId = useId();

    const [open, setOpen] = useState(false);
    const [fromInput, setFromInput] = useState<string>(initialFrom ?? shiftDateKey(today, -6));
    const [toInput, setToInput] = useState<string>(initialTo ?? today);

    const isEditingExistingRange = initialFrom !== undefined && initialTo !== undefined;
    const triggerLabel = t(
        isEditingExistingRange ? "dashboard_changeRange" : "dashboard_customRange",
    );

    const fromKey = toDateKey(fromInput);
    const toKey = toDateKey(toInput);
    const isInverted = Boolean(fromKey && toKey && fromKey > toKey);
    const isFuture = Boolean((fromKey && fromKey > today) || (toKey && toKey > today));
    const canApply = Boolean(fromKey && toKey && !isInverted && !isFuture);
    const dayCount = canApply && fromKey && toKey ? countDaysInclusive(fromKey, toKey) : 0;
    const validationError = isInverted
        ? t("dashboard_invalidDateRange")
        : isFuture
          ? t("dashboard_futureDateRange")
          : undefined;

    const presets: Array<{ label: string; from: DateKey; to: DateKey }> = [
        {
            label: t("dashboard_presetLast14Days"),
            from: shiftDateKey(today, -13),
            to: today,
        },
        {
            label: t("dashboard_presetThisMonth"),
            from: getCurrentMonthStart(today),
            to: today,
        },
        {
            label: t("dashboard_presetLastMonth"),
            ...getLastCalendarMonthRange(today),
        },
    ];

    function handleOpenChange(nextOpen: boolean) {
        if (nextOpen) {
            setFromInput(initialFrom ?? shiftDateKey(today, -6));
            setToInput(initialTo ?? today);
        }
        setOpen(nextOpen);
    }

    function navigateToRange(from: DateKey, to: DateKey) {
        setOpen(false);
        const scope: UsageScope =
            from === to ? { type: "date", date: from } : { type: "custom", from, to };
        // Keep table search/sort (`?q=&sort=`) when moving between scopes.
        void navigate({ pathname: buildScopePath(scope), search });
    }

    function handleSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!fromKey || !toKey || fromKey > toKey || fromKey > today || toKey > today) return;
        navigateToRange(fromKey, toKey);
    }

    return (
        <Popover open={open} onOpenChange={handleOpenChange}>
            <PopoverTrigger
                render={
                    <Button
                        variant="outline"
                        size="sm"
                        className="border-white/10 bg-black/20 font-mono text-xs text-stone-200 hover:bg-neutral-800 hover:text-stone-100"
                    >
                        <CalendarRange className="size-3.5 text-teal-400" />
                        {triggerLabel}
                    </Button>
                }
            />
            <PopoverContent className="w-80 space-y-4">
                <div className="space-y-2">
                    <div className="font-mono text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">
                        {t("dashboard_quickPresets")}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                        {presets.map((preset) => (
                            <Button
                                key={preset.label}
                                type="button"
                                variant="outline"
                                size="xs"
                                className="border-neutral-700 bg-neutral-800/80 font-mono text-stone-200 hover:border-teal-500/40 hover:bg-neutral-800 hover:text-teal-300"
                                onClick={() => navigateToRange(preset.from, preset.to)}
                            >
                                {preset.label}
                            </Button>
                        ))}
                    </div>
                </div>

                <form
                    noValidate
                    onSubmit={handleSubmit}
                    className="space-y-3 border-t border-neutral-800 pt-3"
                >
                    <div className="grid grid-cols-2 gap-2.5">
                        <div className="flex flex-col gap-1">
                            <label
                                htmlFor={fromId}
                                className="font-mono text-xs font-medium text-neutral-400"
                            >
                                {t("dashboard_dateFrom")}
                            </label>
                            <input
                                id={fromId}
                                type="date"
                                max={today}
                                value={fromInput}
                                onChange={(event) => setFromInput(event.target.value)}
                                className="h-8 rounded-md border border-neutral-700 bg-neutral-950 px-2 font-mono text-xs text-stone-100 scheme-dark focus-visible:border-teal-500 focus-visible:ring-2 focus-visible:ring-teal-500/30 focus-visible:outline-none"
                            />
                        </div>
                        <div className="flex flex-col gap-1">
                            <label
                                htmlFor={toId}
                                className="font-mono text-xs font-medium text-neutral-400"
                            >
                                {t("dashboard_dateTo")}
                            </label>
                            <input
                                id={toId}
                                type="date"
                                max={today}
                                value={toInput}
                                onChange={(event) => setToInput(event.target.value)}
                                className="h-8 rounded-md border border-neutral-700 bg-neutral-950 px-2 font-mono text-xs text-stone-100 scheme-dark focus-visible:border-teal-500 focus-visible:ring-2 focus-visible:ring-teal-500/30 focus-visible:outline-none"
                            />
                        </div>
                    </div>

                    {validationError && (
                        <p role="alert" className="text-xs font-medium text-rose-400">
                            {validationError}
                        </p>
                    )}

                    <div className="flex items-center justify-between gap-2 pt-1">
                        <span className="font-mono text-xs text-teal-400">
                            {canApply ? `${dayCount} ${tPlural("dashboard_days", dayCount)}` : ""}
                        </span>
                        <Button type="submit" size="sm" disabled={!canApply} className="font-mono">
                            {t("dashboard_applyRange")}
                        </Button>
                    </div>
                </form>
            </PopoverContent>
        </Popover>
    );
}
