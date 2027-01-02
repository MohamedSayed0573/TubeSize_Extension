import { defineContentScript } from "wxt/utils/define-content-script";

import { sendBackgroundMessage } from "@/messaging";

import { SITE_USAGE_EVENT } from "./genericObserver.content/observer";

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

export default defineContentScript({
    matches: ["<all_urls>"],
    runAt: "document_start",
    allFrames: true,

    main() {
        addEventListener(SITE_USAGE_EVENT, relayUsageEvent);
    },
});
