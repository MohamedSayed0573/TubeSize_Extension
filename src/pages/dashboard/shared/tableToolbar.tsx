import { typedEntries } from "@shared/utils/utils";
import { Search, SearchX } from "lucide-react";
import type { ReactNode } from "react";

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
                className="h-9 min-w-36 border-neutral-700 bg-neutral-950 font-mono text-xs text-stone-200"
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
    children,
}: {
    query: string;
    onQueryChange: (query: string) => void;
    placeholder: string;
    sort: SortKey;
    sortLabels: Readonly<Record<SortKey, MessageKey>>;
    onSortChange: (sort: SortKey) => void;
    /** Scope filters (date range, platform) shown between search and sort. */
    children?: ReactNode;
}) {
    const sortOptions = typedEntries(sortLabels).map(([value, labelKey]) => ({
        value,
        label: t(labelKey),
    }));

    return (
        <search className="flex flex-wrap items-center gap-2 border-b border-neutral-800 bg-neutral-900 px-4 py-3">
            <div className="relative min-w-48 flex-1">
                <Search className="pointer-events-none absolute inset-s-2.5 top-1/2 size-4 -translate-y-1/2 text-neutral-500" />
                <Input
                    type="search"
                    value={query}
                    onChange={(event) => {
                        onQueryChange(event.currentTarget.value);
                    }}
                    placeholder={placeholder}
                    aria-label={placeholder}
                    className="h-9 border-neutral-700 bg-neutral-950 ps-8 font-mono text-stone-200"
                />
            </div>
            {children}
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
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-10 font-mono text-sm text-neutral-400">
            <SearchX className="size-8 text-neutral-600" />
            <span>{t("dashboard_search_noResults", [query.trim()])}</span>
        </div>
    );
}
