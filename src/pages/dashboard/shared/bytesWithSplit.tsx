import type { Traffic } from "@app-types/types";
import TrafficSplit from "@components/trafficSplit";
import { getTotalBytes } from "@shared/domain/traffic";
import { formatBytes } from "@shared/utils/format";

export function BytesWithSplit({ traffic }: { traffic: Traffic }) {
    return (
        <>
            {formatBytes(getTotalBytes(traffic))}
            <TrafficSplit traffic={traffic} />
        </>
    );
}
