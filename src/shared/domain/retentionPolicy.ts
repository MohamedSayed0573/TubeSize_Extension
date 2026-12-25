import type { RetentionDays } from "@app-types/types";
import CONFIG from "@shared/utils/constants";
import { storage } from "@wxt-dev/storage";

// Device-scoped like the usage it deletes: a synced value would delete history on devices where nobody chose it.
const retentionDaysItem = storage.defineItem<unknown>("local:usageRetentionDays");

function toRetentionDays(value: unknown): RetentionDays | null {
    return CONFIG.RETENTION_DAYS.find((days) => days === value) ?? null;
}

/** `null` keeps everything, and so does any stored value that isn't an offered period. */
export async function getRetentionDays(): Promise<RetentionDays | null> {
    return toRetentionDays(await retentionDaysItem.getValue());
}

export function setRetentionDays(days: RetentionDays | null): Promise<void> {
    return days === null ? retentionDaysItem.removeValue() : retentionDaysItem.setValue(days);
}

export function watchRetentionDays(onChange: (days: RetentionDays | null) => void): () => void {
    return retentionDaysItem.watch((next) => {
        onChange(toRetentionDays(next));
    });
}
