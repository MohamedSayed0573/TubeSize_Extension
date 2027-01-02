import type { Traffic } from "@app-types/types";
import type { DashboardColumn, DashboardTableFeatures } from "@hooks/useDashboardTable";
import { getTotalBytes, sumTraffic } from "@shared/domain/traffic";
import { createColumnHelper } from "@tanstack/react-table";

import { t } from "@/i18n/t";

import { BytesWithSplit } from "./bytesWithSplit";
import { ShareBar, TABLE_BYTES_CELL_CLASS } from "./tableStyles";

export const BYTES_COLUMN_LAYOUT = {
    headClassName: "w-36 px-4 text-end",
    cellClassName: TABLE_BYTES_CELL_CLASS,
};

export interface UsageShareRow {
    traffic: Traffic;
    share: number;
}

export function withShare<TData extends { traffic: Traffic }>(
    rows: readonly TData[],
): Array<TData & UsageShareRow> {
    const totalBytes = getTotalBytes(sumTraffic(rows.map(({ traffic }) => traffic)));
    return rows.map((row) => ({
        ...row,
        share: totalBytes > 0 ? (getTotalBytes(row.traffic) / totalBytes) * 100 : 0,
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
        helper.accessor((row) => getTotalBytes(row.traffic), {
            id: "bytes",
            header: () => t("common_dataUsed"),
            cell: ({ row }) => <BytesWithSplit traffic={row.original.traffic} />,
            meta: BYTES_COLUMN_LAYOUT,
        }),
    ]);
}
