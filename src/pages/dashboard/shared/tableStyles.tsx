export const TABLE_PANEL_CLASS =
    "flex flex-col overflow-hidden rounded-xl border border-dash-border bg-dash-surface";
export const TABLE_HEADER_CLASS =
    "bg-dash-surface-raised text-[11px] tracking-wider text-zinc-400 uppercase";
export const TABLE_HEAD_ROW_CLASS = "border-dash-border hover:bg-transparent";
export const TABLE_ROW_CLASS = "border-dash-border transition-colors hover:bg-white/[0.03]";
export const TABLE_FOOTER_CLASS = "border-dash-border bg-dash-surface-raised";
export const TABLE_INDEX_CELL_CLASS =
    "w-12 text-center font-mono text-xs text-zinc-500 tabular-nums";
export const TABLE_BYTES_CELL_CLASS =
    "px-4 text-end font-mono font-medium whitespace-nowrap text-zinc-100 tabular-nums";

export function ShareBar({ share }: { share: number }) {
    return (
        <div className="flex items-center gap-2.5">
            <div className="h-1.5 w-20 overflow-hidden rounded-full bg-white/6" aria-hidden="true">
                <div
                    className="bg-dash-accent/80 h-full rounded-full"
                    style={{ width: `${Math.min(100, Math.max(share, 0))}%` }}
                />
            </div>
            <span className="font-mono text-xs text-zinc-400 tabular-nums">
                {share.toFixed(1)}%
            </span>
        </div>
    );
}
