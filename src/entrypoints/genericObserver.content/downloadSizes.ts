import type { UsageMeter } from "./helpers";

export interface DownloadCount {
    /** Takes bytes as the page reads them, which is after the browser has unpacked them. */
    add(bytes: number): void;
    end(): void;
}

export interface DownloadSizer {
    /** Counts one response. A compressed one counts at its downloaded size once it has ended. */
    start(isCompressed: boolean): DownloadCount;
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
    const waiting = new Set<() => boolean>();

    const remember = (entries: PerformanceEntryList) => {
        const resources = entries.filter(
            (entry): entry is PerformanceResourceTiming => entry.entryType === "resource",
        );
        for (const entry of resources) {
            const { initiatorType, encodedBodySize, decodedBodySize } = entry;
            if (initiatorType !== "fetch" && initiatorType !== "xmlhttprequest") continue;
            if (encodedBodySize > 0 && encodedBodySize !== decodedBodySize) recent.push(entry);
        }
        recent.splice(0, recent.length - MAX_RECENT);
        for (const retry of waiting) if (retry()) waiting.delete(retry);
    };
    const observer = Observer && new Observer((list) => remember(list.getEntries()));
    observer?.observe({ type: "resource" });

    /** Finds the record by size, as redirects and repeated requests make addresses ambiguous. */
    const takeDownloadedBytes = (readBytes: number): number | undefined => {
        // Firefox gives the progress of an XMLHttpRequest in compressed bytes already.
        const index = recent.findLastIndex(
            ({ decodedBodySize, encodedBodySize }) =>
                decodedBodySize === readBytes || encodedBodySize === readBytes,
        );
        const [record] = index === -1 ? [] : recent.splice(index, 1);
        if (!record) return undefined;
        const { requestStart, transferSize, encodedBodySize } = record;
        // `requestStart` is 0 when another site hides how its response was transferred.
        const isFromCache = requestStart > 0 && transferSize < encodedBodySize;
        return isFromCache ? 0 : encodedBodySize;
    };

    const countOnceRecorded = (readBytes: number) => {
        const count = () => {
            const bytes = takeDownloadedBytes(readBytes);
            if (bytes === undefined) return false;
            clearTimeout(timeoutId);
            m.add(bytes);
            return true;
        };
        const timeoutId = setTimeout(() => {
            waiting.delete(count);
            m.add(readBytes);
        }, RECORD_WAIT_MS);
        if (!count()) waiting.add(count);
    };

    return {
        start(isCompressed) {
            const holdUntil =
                observer && isCompressed ? performance.now() + MAX_HOLD_MS : undefined;
            let held = 0;
            return {
                add(bytes) {
                    held += bytes;
                    if (holdUntil !== undefined && performance.now() < holdUntil) return;
                    m.add(held);
                    held = 0;
                },
                end() {
                    if (held > 0) countOnceRecorded(held);
                    held = 0;
                },
            };
        },
        stop() {
            observer?.disconnect();
            waiting.clear();
        },
    };
}
