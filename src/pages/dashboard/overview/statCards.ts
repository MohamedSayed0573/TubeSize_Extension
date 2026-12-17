import type { UsageRange } from "@app-types/types";
import { Activity, CalendarDays, CalendarRange, Database, type LucideIcon } from "lucide-react";

export const STAT_CARD_CLASS =
    "group flex flex-col gap-3 rounded-xl border border-dash-border bg-dash-surface p-4 transition-colors hover:border-dash-border-strong hover:bg-dash-surface-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dash-accent/60";

export const STAT_CARDS: ReadonlyArray<{ range: UsageRange; icon: LucideIcon }> = [
    { range: "today", icon: CalendarDays },
    { range: "week", icon: CalendarRange },
    { range: "month", icon: Activity },
    { range: "lifetime", icon: Database },
];
