import type { BrowserContext, Response } from "@playwright/test";

import type { NetworkEntry, NetworkRequest, NetworkSummary } from "./protocol";

const MAX_RECORDED_ENTRIES = 2000;
const MAX_MANIFEST_BYTES = 64 * 1024;
const TOP_WITHOUT_CL_LIMIT = 5;

export function parsePositiveContentLength(raw: string | undefined): number | null {
    if (!raw) return null;
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function isManifestResponse(url: string, contentType: string): boolean {
    const lowerCt = contentType.toLowerCase();
    if (lowerCt.includes("mpegurl") || lowerCt.includes("dash+xml")) return true;
    try {
        const pathname = new URL(url).pathname.toLowerCase();
        return pathname.endsWith(".m3u8") || pathname.endsWith(".mpd");
    } catch {
        const stripped = url.split(/[?#]/, 1)[0]?.toLowerCase() ?? "";
        return stripped.endsWith(".m3u8") || stripped.endsWith(".mpd");
    }
}

export function filterNetworkEntries(
    entries: readonly NetworkEntry[],
    opts: Pick<NetworkRequest, "filter" | "type" | "includeBlobs" | "manifests" | "limit">,
): { totalMatched: number; entries: NetworkEntry[] } {
    const filterNeedle = opts.filter?.trim().toLowerCase();
    const typeNeedle = opts.type?.trim().toLowerCase();

    const matched: NetworkEntry[] = [];
    for (const entry of entries) {
        if (!opts.includeBlobs && entry.isBlobOrData) continue;
        if (typeNeedle && entry.resourceType.toLowerCase() !== typeNeedle) continue;
        if (
            filterNeedle &&
            !entry.url.toLowerCase().includes(filterNeedle) &&
            !entry.contentType.toLowerCase().includes(filterNeedle) &&
            !entry.frameUrl.toLowerCase().includes(filterNeedle)
        ) {
            continue;
        }
        matched.push(
            opts.manifests
                ? entry
                : entry.manifestText !== undefined
                  ? { ...entry, manifestText: undefined }
                  : entry,
        );
    }

    const totalMatched = matched.length;
    const limited = matched.length > opts.limit ? matched.slice(-opts.limit) : matched;
    return { totalMatched, entries: limited };
}

export function summarizeNetwork(
    entries: readonly NetworkEntry[],
    dbTotalBytes: number,
    dbTodayUsage: Record<string, number>,
): NetworkSummary {
    let wireCount = 0;
    let wireContentLengthSum = 0;
    let wireWithoutContentLengthCount = 0;
    let wireWithoutContentLengthBytes = 0;
    let wireEncodedBodyTotal = 0;
    let wireEncodedHeadersTotal = 0;
    let blobOrDataCount = 0;
    let blobOrDataBytes = 0;

    const withoutContentLength: NetworkEntry[] = [];

    for (const entry of entries) {
        if (entry.isBlobOrData) {
            blobOrDataCount += 1;
            blobOrDataBytes += entry.encodedBodySize;
            continue;
        }
        wireCount += 1;
        wireEncodedBodyTotal += entry.encodedBodySize;
        wireEncodedHeadersTotal += entry.encodedHeadersSize;

        if (entry.contentLength !== null && entry.contentLength > 0) {
            wireContentLengthSum += entry.contentLength;
        } else {
            wireWithoutContentLengthCount += 1;
            wireWithoutContentLengthBytes += entry.encodedBodySize;
            withoutContentLength.push(entry);
        }
    }

    const topWithoutContentLength = withoutContentLength
        .toSorted((a, b) => b.encodedBodySize - a.encodedBodySize)
        .slice(0, TOP_WITHOUT_CL_LIMIT)
        .map((e) => ({
            url: e.url,
            status: e.status,
            resourceType: e.resourceType,
            contentType: e.contentType,
            encodedBodySize: e.encodedBodySize,
            transferEncoding: e.transferEncoding,
            contentEncoding: e.contentEncoding,
        }));

    const coveragePct =
        wireEncodedBodyTotal > 0
            ? Math.round((dbTotalBytes / wireEncodedBodyTotal) * 1000) / 10
            : null;

    return {
        totalRecorded: entries.length,
        wireCount,
        wireContentLengthSum,
        wireWithoutContentLengthCount,
        wireWithoutContentLengthBytes,
        topWithoutContentLength,
        wireEncodedBodyTotal,
        wireEncodedHeadersTotal,
        blobOrDataCount,
        blobOrDataBytes,
        dbTotalBytes,
        dbTodayUsage,
        coveragePct,
    };
}

export interface NetworkRecorder {
    getEntries: () => readonly NetworkEntry[];
    clear: () => void;
    detach: () => void;
}

export function createNetworkRecorder(context: BrowserContext): NetworkRecorder {
    let entries: NetworkEntry[] = [];
    let generation = 0;

    const onResponse = (resp: Response) => {
        const url = resp.url();
        if (url.startsWith("chrome-extension://")) return;

        const captureGeneration = generation;
        const req = resp.request();
        const method = req.method();
        const status = resp.status();
        const resourceType = req.resourceType();
        const fromServiceWorker = resp.fromServiceWorker();
        const isBlobOrData = url.startsWith("blob:") || url.startsWith("data:");
        const ts = Date.now();
        let frameUrl = "";
        try {
            frameUrl = req.frame().url();
        } catch {
            frameUrl = "";
        }

        const recordAsync = async () => {
            const [resHeaders, reqHeaders] = await Promise.all([
                resp.allHeaders().catch((): Record<string, string> => ({})),
                req.allHeaders().catch((): Record<string, string> => ({})),
            ]);

            if (captureGeneration !== generation) return;

            const contentType = resHeaders["content-type"] ?? "";
            const contentLength = parsePositiveContentLength(resHeaders["content-length"]);
            const contentRange = resHeaders["content-range"] ?? null;
            const contentEncoding = resHeaders["content-encoding"] ?? null;
            const transferEncoding = resHeaders["transfer-encoding"] ?? null;
            const reqRange = reqHeaders.range ?? null;

            const entry: NetworkEntry = {
                url,
                method,
                status,
                resourceType,
                frameUrl,
                fromServiceWorker,
                contentType,
                contentLength,
                contentRange,
                contentEncoding,
                transferEncoding,
                reqRange,
                encodedBodySize: 0,
                encodedHeadersSize: 0,
                isBlobOrData,
                ts,
            };

            entries.push(entry);
            if (entries.length > MAX_RECORDED_ENTRIES) {
                entries.splice(0, entries.length - MAX_RECORDED_ENTRIES);
            }

            await resp.finished().catch(() => null);
            if (captureGeneration !== generation) return;

            const sizes = await req.sizes().catch(() => null);
            if (sizes) {
                entry.encodedBodySize = Math.max(0, sizes.responseBodySize);
                entry.encodedHeadersSize = Math.max(0, sizes.responseHeadersSize);
            }

            // Only read text for small HLS/DASH manifests; never call resp.body() on binary/large responses.
            if (
                !isBlobOrData &&
                status >= 200 &&
                status < 300 &&
                isManifestResponse(url, contentType) &&
                (contentLength === null || contentLength <= MAX_MANIFEST_BYTES) &&
                entry.encodedBodySize <= MAX_MANIFEST_BYTES
            ) {
                const text = await resp.text().catch(() => null);
                if (
                    text !== null &&
                    captureGeneration === generation &&
                    Buffer.byteLength(text, "utf8") <= MAX_MANIFEST_BYTES
                ) {
                    entry.manifestText = text;
                }
            }
        };

        void recordAsync();
    };

    context.on("response", onResponse);

    return {
        getEntries: () => entries,
        clear: () => {
            generation += 1;
            entries = [];
        },
        detach: () => {
            context.off("response", onResponse);
        },
    };
}
