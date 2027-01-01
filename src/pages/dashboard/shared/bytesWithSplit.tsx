import TrafficSplit from "@components/trafficSplit";
import { formatBytes } from "@shared/utils/format";

export function BytesWithSplit({
    totalBytes,
    uploadedBytes,
}: {
    totalBytes: number;
    uploadedBytes?: number;
}) {
    return (
        <>
            {formatBytes(totalBytes)}
            {uploadedBytes !== undefined && (
                <TrafficSplit totalBytes={totalBytes} uploadedBytes={uploadedBytes} />
            )}
        </>
    );
}
