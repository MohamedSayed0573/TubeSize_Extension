import type { DashboardColumn, DashboardTableFeatures } from "@hooks/useDashboardTable";
import { createColumnHelper } from "@tanstack/react-table";

import { t } from "@/i18n/t";

import { BytesWithSplit } from "./bytesWithSplit";
import { ShareBar, TABLE_BYTES_CELL_CLASS } from "./tableStyles";

export const BYTES_COLUMN_LAYOUT = {
    headClassName: "w-36 px-4 text-end",
    cellClassName: TABLE_BYTES_CELL_CLASS,
};

export interface UsageShareRow {
    bytes: number;
    share: number;
    uploadedBytes?: number;
}

export function withShare<TData extends { bytes: number }>(
    rows: readonly TData[],
    totalBytes: number,
): Array<TData & UsageShareRow> {
    return rows.map((row) => ({
        ...row,
        share: totalBytes > 0 ? (row.bytes / totalBytes) * 100 : 0,
    }));
}

export function createUsageColumns<TData extends UsageShareRow>(): Array<DashboardColumn<TData>> {
    const helper = createColumnHelper<DashboardTableFeatures, TData>();
    return helper.columns([
        helper.accessor((row) => row.share, {
            id: "share",
            header: () => t("common_share"),
            cell: ({ row }) => <ShareBar share={row.original.share} />,
            meta: { headClassName: "w-44" },
        }),
        helper.accessor((row) => row.bytes, {
            id: "bytes",
            header: () => t("common_dataUsed"),
            cell: ({ row: { original } }) => (
                <BytesWithSplit
                    totalBytes={original.bytes}
                    uploadedBytes={original.uploadedBytes}
                />
            ),
            meta: BYTES_COLUMN_LAYOUT,
        }),
    ]);
}
