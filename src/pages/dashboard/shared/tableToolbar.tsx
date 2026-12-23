import { typedEntries } from "@shared/utils/utils";
import { Search, SearchX } from "lucide-react";
import { startTransition, useOptimistic, type ReactNode } from "react";

import { Input } from "@/components/ui/input";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { t, type MessageKey } from "@/i18n/t";

interface ToolbarOption<Value extends string> {
    value: Value;
    label: string;
}

export function ToolbarSelect<Value extends string>({
    label,
    value,
    options,
    onValueChange,
}: {
    label: string;
    value: Value;
    options: ReadonlyArray<ToolbarOption<Value>>;
    onValueChange: (value: Value) => void;
}) {
    return (
        <Select
            value={value}
            items={options}
            onValueChange={(next) => {
                const option = options.find((candidate) => candidate.value === next);
                if (option) onValueChange(option.value);
            }}
        >
            <SelectTrigger
                aria-label={label}
                className="border-dash-border-strong bg-dash-bg h-9 min-w-36 text-xs text-zinc-200"
            >
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                {options.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                        {option.label}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}

export default function TableToolbar<SortKey extends string>({
    query,
    onQueryChange,
    placeholder,
    sort,
    sortLabels,
    onSortChange,
    filters,
}: {
    query: string;
    onQueryChange: (query: string) => Promise<void>;
    placeholder: string;
    sort: SortKey;
    sortLabels: Readonly<Record<SortKey, MessageKey>>;
    onSortChange: (sort: SortKey) => void;
    filters?: ReactNode;
}) {
    // The router updates the URL at low priority, so binding the input to it drops letters.
    const [typedQuery, setTypedQuery] = useOptimistic(query);
    const sortOptions = typedEntries(sortLabels).map(([value, labelKey]) => ({
        value,
        label: t(labelKey),
    }));

    return (
        <search className="border-dash-border flex flex-wrap items-center gap-2 border-b px-4 py-3">
            <div className="relative min-w-48 flex-1">
                <Search className="pointer-events-none absolute inset-s-2.5 top-1/2 size-4 -translate-y-1/2 text-zinc-500" />
                <Input
                    type="search"
                    value={typedQuery}
                    onChange={(event) => {
                        const nextQuery = event.currentTarget.value;
                        startTransition(async () => {
                            setTypedQuery(nextQuery);
                            await onQueryChange(nextQuery);
                        });
                    }}
                    placeholder={placeholder}
                    aria-label={placeholder}
                    className="border-dash-border-strong bg-dash-bg h-9 ps-8 text-zinc-200"
                />
            </div>
            {filters}
            <ToolbarSelect
                label={t("dashboard_sort_label")}
                value={sort}
                options={sortOptions}
                onValueChange={onSortChange}
            />
        </search>
    );
}

export function NoSearchResults({ query }: { query: string }) {
    return (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-10 text-sm text-zinc-400">
            <SearchX className="size-8 text-zinc-600" />
            <span>{t("dashboard_search_noResults", [query.trim()])}</span>
        </div>
    );
}
