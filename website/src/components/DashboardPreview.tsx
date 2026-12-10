import { Activity, Calendar, CalendarRange, Database } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

interface DayEntry {
    label: string;
    full: string;
    pct: number;
    total: string;
    sites: readonly (readonly [string, string])[];
}

const DAYS: readonly DayEntry[] = [
    {
        label: "Nov 21",
        full: "Nov 21, 2026",
        pct: 46,
        total: "1.18 GB",
        sites: [
            ["youtube.com", "720 MB"],
            ["twitch.tv", "310 MB"],
            ["reddit.com", "150 MB"],
        ],
    },
    {
        label: "Nov 22",
        full: "Nov 22, 2026",
        pct: 64,
        total: "1.64 GB",
        sites: [
            ["youtube.com", "1.02 GB"],
            ["kick.com", "440 MB"],
            ["github.com", "180 MB"],
        ],
    },
    {
        label: "Nov 23",
        full: "Nov 23, 2026",
        pct: 38,
        total: "960 MB",
        sites: [
            ["youtube.com", "540 MB"],
            ["instagram.com", "260 MB"],
            ["x.com", "160 MB"],
        ],
    },
    {
        label: "Nov 24",
        full: "Nov 24, 2026",
        pct: 92,
        total: "2.38 GB",
        sites: [
            ["youtube.com", "1.45 GB"],
            ["twitch.tv", "680 MB"],
            ["kick.com", "250 MB"],
        ],
    },
    {
        label: "Nov 25",
        full: "Nov 25, 2026",
        pct: 54,
        total: "1.39 GB",
        sites: [
            ["youtube.com", "840 MB"],
            ["twitch.tv", "370 MB"],
            ["github.com", "180 MB"],
        ],
    },
    {
        label: "Nov 26",
        full: "Nov 26, 2026",
        pct: 74,
        total: "1.91 GB",
        sites: [
            ["youtube.com", "1.12 GB"],
            ["kick.com", "510 MB"],
            ["reddit.com", "280 MB"],
        ],
    },
    {
        label: "Nov 27",
        full: "Nov 27, 2026",
        pct: 50,
        total: "1.24 GB",
        sites: [
            ["youtube.com", "890 MB"],
            ["twitch.tv", "240 MB"],
            ["github.com", "110 MB"],
        ],
    },
];

const SITE_COLORS = ["#ef4444", "#ec4899", "#f97316", "#eab308", "#84cc16"] as const;

const SITES_DATA = [
    { name: "youtube.com", width: "100%", bytes: "18.4 GB", color: SITE_COLORS[0] },
    { name: "twitch.tv", width: "46%", bytes: "8.5 GB", color: SITE_COLORS[1] },
    { name: "kick.com", width: "24%", bytes: "4.4 GB", color: SITE_COLORS[2] },
    { name: "instagram.com", width: "13%", bytes: "2.3 GB", color: SITE_COLORS[3] },
    { name: "github.com", width: "7%", bytes: "1.2 GB", color: SITE_COLORS[4] },
] as const;

export function DashboardPreview() {
    const { t } = useTranslation();
    const [chartMode, setChartMode] = useState<"daily" | "sites">("daily");
    const [selectedIdx, setSelectedIdx] = useState(3);
    const activeDay = DAYS[selectedIdx] ?? DAYS[3]!;

    const stats = [
        {
            label: t("statToday"),
            value: "1.24 GB",
            badgeClass: "bg-sky-100 text-sky-600",
            icon: <Calendar className="size-3" strokeWidth={2.2} aria-hidden="true" />,
        },
        {
            label: t("statWeek"),
            value: "8.62 GB",
            badgeClass: "bg-emerald-100 text-emerald-600",
            icon: <CalendarRange className="size-3" strokeWidth={2.2} aria-hidden="true" />,
        },
        {
            label: t("statMonth"),
            value: "34.8 GB",
            badgeClass: "bg-violet-100 text-violet-600",
            icon: <Activity className="size-3" strokeWidth={2.2} aria-hidden="true" />,
        },
        {
            label: t("statLifetime"),
            value: "112.4 GB",
            badgeClass: "bg-amber-100 text-amber-600",
            icon: <Database className="size-3" strokeWidth={2.2} aria-hidden="true" />,
        },
    ];

    return (
        <div className="rounded-xl border border-[#d8e0ea] bg-white p-4 shadow-[0_8px_24px_-16px_rgba(20,24,31,0.12)] dark:border-slate-700 dark:bg-[#151b23]">
            {/* 4-column StatsRow */}
            <div className="mb-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {stats.map((s) => (
                    <div
                        key={s.label}
                        className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-900/70"
                    >
                        <div className="flex items-center gap-1.5 font-mono text-[11px] font-semibold whitespace-nowrap text-teal-700 uppercase dark:text-teal-400">
                            <span
                                className={`inline-flex size-5 shrink-0 items-center justify-center rounded-md ${s.badgeClass}`}
                            >
                                {s.icon}
                            </span>
                            <span className="truncate">{s.label}</span>
                        </div>
                        <div className="flex items-baseline justify-between gap-1.5">
                            <span
                                className="font-mono text-base font-bold whitespace-nowrap text-[#14181f] sm:text-[17px] dark:text-slate-100"
                                dir="ltr"
                            >
                                {s.value}
                            </span>
                            <span className="font-mono text-[10px] whitespace-nowrap text-teal-600 underline dark:text-teal-400">
                                {t("viewDetails")}
                            </span>
                        </div>
                    </div>
                ))}
            </div>

            {/* UsageChartSection */}
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-900/70">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2">
                        <span className="inline-flex size-6 items-center justify-center rounded-md bg-emerald-100 text-emerald-600 dark:bg-emerald-950 dark:text-emerald-400">
                            <Database className="size-3.25" strokeWidth={2.2} aria-hidden="true" />
                        </span>
                        <h3 className="text-sm font-bold text-[#14181f] dark:text-slate-100">
                            {chartMode === "daily" ? t("chartDailyTitle") : t("chartSitesTitle")}
                        </h3>
                    </div>

                    <div className="flex items-center gap-2">
                        <div className="flex rounded-md border border-[#dce4ee] bg-[#edf1f6] p-0.5 dark:border-slate-700 dark:bg-slate-800">
                            <button
                                type="button"
                                onClick={() => setChartMode("daily")}
                                className={
                                    chartMode === "daily"
                                        ? "cursor-pointer rounded-sm bg-white px-2.5 py-1 text-[11.5px] font-semibold text-[#14181f] shadow-xs dark:bg-slate-700 dark:text-slate-100"
                                        : "cursor-pointer rounded-sm px-2.5 py-1 text-[11.5px] font-semibold text-slate-500 hover:text-[#14181f] dark:text-slate-400 dark:hover:text-slate-100"
                                }
                            >
                                {t("byDay")}
                            </button>
                            <button
                                type="button"
                                onClick={() => setChartMode("sites")}
                                className={
                                    chartMode === "sites"
                                        ? "cursor-pointer rounded-sm bg-white px-2.5 py-1 text-[11.5px] font-semibold text-[#14181f] shadow-xs dark:bg-slate-700 dark:text-slate-100"
                                        : "cursor-pointer rounded-sm px-2.5 py-1 text-[11.5px] font-semibold text-slate-500 hover:text-[#14181f] dark:text-slate-400 dark:hover:text-slate-100"
                                }
                            >
                                {t("bySite")}
                            </button>
                        </div>

                        <span className="inline-flex items-center gap-1 rounded-md border border-teal-200 bg-teal-50 px-2 py-1 text-[11.5px] whitespace-nowrap text-teal-700 dark:border-teal-800 dark:bg-teal-950/60 dark:text-teal-300">
                            <strong className="font-mono font-bold">14</strong>
                            <span>{t("daysWord")}</span>
                        </span>
                    </div>
                </div>

                {chartMode === "daily" ? (
                    <div
                        className="grid grid-cols-1 items-end gap-4 md:grid-cols-[1fr_220px]"
                        dir="ltr"
                    >
                        <div className="flex h-32 items-end gap-2 border-b border-slate-200 px-1 pt-2 dark:border-slate-700">
                            {DAYS.map((d, idx) => {
                                const isSelected = idx === selectedIdx;
                                return (
                                    <button
                                        key={d.label}
                                        type="button"
                                        onMouseEnter={() => setSelectedIdx(idx)}
                                        onClick={() => setSelectedIdx(idx)}
                                        className="group flex h-full flex-1 cursor-pointer flex-col items-center justify-end gap-1.5"
                                    >
                                        <span
                                            className={
                                                isSelected
                                                    ? "w-full rounded-t bg-[#14181f] transition-colors dark:bg-slate-100"
                                                    : "w-full rounded-t bg-slate-300 transition-colors group-hover:bg-[#14181f] dark:bg-slate-700 dark:group-hover:bg-slate-100"
                                            }
                                            style={{ height: `${d.pct}%` }}
                                        />
                                        <span className="pb-1 text-[10px] whitespace-nowrap text-slate-500 dark:text-slate-400">
                                            {d.label}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>

                        <div className="rounded-xl border border-[#dce4ee] bg-white px-3 py-2.5 text-xs shadow-[0_8px_20px_-10px_rgba(20,24,31,0.15)] dark:border-slate-700 dark:bg-[#151b23]">
                            <div className="mb-1.5 font-bold text-[#14181f] dark:text-slate-100">
                                {activeDay.full}
                            </div>
                            <div className="flex items-center justify-between gap-2 py-0.5">
                                <span className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                                    <span className="size-2.5 shrink-0 rounded-xs bg-[#14181f] dark:bg-slate-100" />
                                    {t("allSites")}
                                </span>
                                <span className="font-mono text-[11px] font-semibold text-[#14181f] dark:text-slate-100">
                                    {activeDay.total}
                                </span>
                            </div>
                            {activeDay.sites.map(([site, size], i) => (
                                <div
                                    key={site}
                                    className="flex items-center justify-between gap-2 py-0.5"
                                >
                                    <span className="flex min-w-0 items-center gap-1.5 text-slate-600 dark:text-slate-300">
                                        <span
                                            className="size-2.5 shrink-0 rounded-xs"
                                            style={{ backgroundColor: SITE_COLORS[i] }}
                                        />
                                        <span className="truncate">{site}</span>
                                    </span>
                                    <span className="font-mono text-[11px] font-semibold text-[#14181f] dark:text-slate-100">
                                        {size}
                                    </span>
                                </div>
                            ))}
                        </div>
                    </div>
                ) : (
                    <div className="flex flex-col gap-2.5 py-1" dir="ltr">
                        {SITES_DATA.map((site) => (
                            <div
                                key={site.name}
                                className="grid grid-cols-[104px_1fr_60px] items-center gap-3 text-xs"
                            >
                                <span className="truncate text-right font-bold text-[#14181f] dark:text-slate-100">
                                    {site.name}
                                </span>
                                <div className="flex h-5 items-center">
                                    <div
                                        className="h-full rounded-r-md"
                                        style={{ width: site.width, backgroundColor: site.color }}
                                    />
                                </div>
                                <span className="font-mono text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">
                                    {site.bytes}
                                </span>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}
