import type { UsageMeter } from "./helpers";

export interface DownloadCount {
    /** Takes bytes as the page reads them, which is after the browser has unpacked them. */
    add(bytes: number): void;
    end(): void;
}

export interface DownloadSizer {
    /**
     * Counts one response to a request sent at `sentAt`. One that may be compressed counts at its
     * downloaded size once it has ended.
     */
    start(mayBeCompressed: boolean, sentAt: number): DownloadCount;
    /** Counts at once, as read, everything that still waits for its downloaded size. */
    release(): void;
    stop(): void;
}

// Serialized into blob: workers via Function.prototype.toString(), so it must
// stay self-contained and reference only its parameters and JS/DOM globals.
export function createDownloadSizer(
    m: UsageMeter,
    Observer: typeof PerformanceObserver | undefined,
): DownloadSizer {
    const MAX_RECENT = 50;
    // The browser's record follows the end of a response within milliseconds.
    const RECORD_WAIT_MS = 1000;
    // Some compressed responses, like a chat's event stream, stay open for as long as the page does.
    const MAX_HOLD_MS = 30_000;

    const recent: PerformanceResourceTiming[] = [];
    const waiting = new Set<() => void>();
    const releases = new Set<() => void>();

    const remember = (entries: PerformanceEntryList) => {
        const resources = entries.filter(
            (entry): entry is PerformanceResourceTiming => entry.entryType === "resource",
        );
        for (const entry of resources) {
            const { initiatorType, encodedBodySize, decodedBodySize } = entry;
            if (initiatorType !== "fetch" && initiatorType !== "xmlhttprequest") continue;
            if (encodedBodySize > 0 && encodedBodySize !== decodedBodySize) recent.push(entry);
        }
        for (const retry of waiting) retry();
        recent.splice(0, recent.length - MAX_RECENT);
    };
    const observer = Observer && new Observer((list) => remember(list.getEntries()));
    observer?.observe({ type: "resource" });

    /** Finds the record by size, as redirects and repeated requests make addresses ambiguous. */
    const takeDownloadedBytes = (readBytes: number, sentAt: number): number | undefined => {
        // Requests that overlap may swap records of the same size, which leaves the total right. So
        // rule out only a response that had ended before this request was sent.
        const candidates = recent.filter(({ responseEnd }) => responseEnd >= sentAt);
        const record =
            candidates.find(({ decodedBodySize }) => decodedBodySize === readBytes) ??
            // Firefox gives the progress of an XMLHttpRequest in compressed bytes already.
            candidates.find(
                ({ initiatorType, encodedBodySize }) =>
                    initiatorType === "xmlhttprequest" && encodedBodySize === readBytes,
            );
        if (!record) return undefined;
        recent.splice(recent.indexOf(record), 1);
        const { requestStart, transferSize, encodedBodySize } = record;
        // `requestStart` is 0 when another site hides how its response was transferred.
        const isFromCache = requestStart > 0 && transferSize < encodedBodySize;
        return isFromCache ? 0 : encodedBodySize;
    };

    const countOnceRecorded = (readBytes: number, sentAt: number) => {
        const count = (): void => {
            const bytes = takeDownloadedBytes(readBytes, sentAt);
            if (bytes !== undefined) settle(bytes);
        };
        const settle = (bytes: number) => {
            clearTimeout(timeoutId);
            waiting.delete(count);
            releases.delete(release);
            m.add(bytes);
        };
        const release = () => settle(readBytes);
        const timeoutId = setTimeout(release, RECORD_WAIT_MS);
        waiting.add(count);
        releases.add(release);
        count();
    };

    return {
        start(mayBeCompressed, sentAt) {
            let isHolding = observer !== undefined && mayBeCompressed;
            let held = 0;
            const release = () => {
                isHolding = false;
                clearTimeout(timeoutId);
                releases.delete(release);
                m.add(held);
                held = 0;
            };
            const timeoutId = isHolding ? setTimeout(release, MAX_HOLD_MS) : undefined;
            if (isHolding) releases.add(release);
            return {
                add(bytes) {
                    if (isHolding) held += bytes;
                    else m.add(bytes);
                },
                end() {
                    clearTimeout(timeoutId);
                    releases.delete(release);
                    if (held > 0) countOnceRecorded(held, sentAt);
                    held = 0;
                },
            };
        },
        release() {
            for (const releaseOne of releases) releaseOne();
        },
        stop() {
            observer?.disconnect();
            waiting.clear();
            releases.clear();
        },
    };
}
