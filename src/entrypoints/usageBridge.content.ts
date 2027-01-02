import { defineContentScript } from "wxt/utils/define-content-script";

import { sendBackgroundMessage } from "@/messaging";

import { CANCELLED_DOWNLOAD_EVENT, SITE_USAGE_EVENT } from "./genericObserver.content/observer";

function isByteCount(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function parseTraffic(detail: unknown) {
    if (typeof detail !== "object" || detail === null) return undefined;
    if (!("downloaded" in detail) || !("uploaded" in detail)) return undefined;
    const { downloaded, uploaded } = detail;
    if (!isByteCount(downloaded) || !isByteCount(uploaded)) return undefined;
    return downloaded + uploaded > 0 ? { downloaded, uploaded } : undefined;
}

export function relayUsageEvent(event: Event): void {
    const traffic = parseTraffic("detail" in event ? event.detail : undefined);
    if (!traffic) return;

    void sendBackgroundMessage("addUsage", traffic).catch((err: unknown) => {
        console.error("[usageBridge] Failed to record site usage", err);
    });
}

/**
 * Reports the size of this page's own HTML file, which no page code requests. Read here rather than
 * in the page's world, where the page could change what `performance` returns.
 */
export function reportPageDownload(): void {
    const [page] = performance.getEntriesByType("navigation");
    if (!(page instanceof PerformanceNavigationTiming)) return;
    const { name: url, encodedBodySize, decodedBodySize, transferSize, workerStart } = page;
    // Less was transferred than the body when it came from the cache, even if the server was asked.
    if (encodedBodySize === 0 || transferSize < encodedBodySize) return;

    // A page that a service worker passes on has only its unpacked size, often ten times too high.
    // A page that was never compressed looks the same here, so it is left out too.
    if (workerStart > 0 && encodedBodySize === decodedBodySize) return;

    void sendBackgroundMessage("addPageDownload", { url, bytes: encodedBodySize }).catch(
        (err: unknown) => {
            console.error("[usageBridge] Failed to record the page's own size", err);
        },
    );
}

export function relayCancelledDownload(event: Event): void {
    const detail: unknown = "detail" in event ? event.detail : undefined;
    if (typeof detail !== "object" || detail === null) return;
    if (!("url" in detail) || !("bytes" in detail)) return;
    const { url, bytes } = detail;
    if (typeof url !== "string" || !isByteCount(bytes) || bytes === 0) return;
    void sendBackgroundMessage("addCancelledDownload", { url, bytes }).catch((err: unknown) => {
        console.error("[usageBridge] Failed to record a stopped download", err);
    });
}

export default defineContentScript({
    matches: ["<all_urls>"],
    runAt: "document_start",
    allFrames: true,

    main() {
        addEventListener(SITE_USAGE_EVENT, relayUsageEvent);
        addEventListener(CANCELLED_DOWNLOAD_EVENT, relayCancelledDownload);
        // By then the whole file has arrived.
        document.addEventListener("DOMContentLoaded", reportPageDownload, { once: true });
    },
});
