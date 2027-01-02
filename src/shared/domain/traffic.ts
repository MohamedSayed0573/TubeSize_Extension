import type { Origin, Traffic } from "@app-types/types";
import type { SiteUsage } from "@shared/utils/schema";
import { typedEntries } from "@shared/utils/utils";

export function getTotalBytes({ downloaded, uploaded }: Traffic): number {
    return downloaded + uploaded;
}

export function sumTraffic(items: readonly Traffic[]): Traffic {
    const sum = { downloaded: 0, uploaded: 0 };
    for (const { downloaded, uploaded } of items) {
        sum.downloaded += downloaded;
        sum.uploaded += uploaded;
    }
    return sum;
}

/**
 * Splits a stored day into each site's traffic. Days recorded before uploads were saved
 * separately have no `uploads`, so all their bytes count as downloaded.
 */
export function readDayTraffic({
    usage,
    uploads,
}: Pick<SiteUsage, "usage" | "uploads">): Array<[Origin, Traffic]> {
    return typedEntries(usage).map(([origin, bytes]) => {
        const uploaded = uploads?.[origin] ?? 0;
        return [origin, { downloaded: bytes - uploaded, uploaded }];
    });
}

export function sumDaysTraffic(days: readonly SiteUsage[]): Traffic {
    return sumTraffic(days.flatMap(readDayTraffic).map(([, traffic]) => traffic));
}
