import type { UsageDeletion } from "@app-types/types";
import { getRetentionDays } from "@shared/domain/retentionPolicy";
import { getDateKey, shiftDateKey } from "@shared/utils/dateUtils";

/** Never rejects: a failed run is logged and retried at the next midnight or browser start. */
export async function applyRetentionPolicy(
    deleteUsage: (deletion: UsageDeletion) => Promise<unknown>,
): Promise<void> {
    try {
        const retentionDays = await getRetentionDays();
        if (retentionDays === null) return;
        await deleteUsage({ type: "before", day: shiftDateKey(getDateKey(), -retentionDays) });
    } catch (err) {
        console.error("Failed to delete usage past the retention period:", err);
    }
}
