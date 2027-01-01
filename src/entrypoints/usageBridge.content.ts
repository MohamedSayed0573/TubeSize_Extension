import { defineContentScript } from "wxt/utils/define-content-script";

import { sendBackgroundMessage } from "@/messaging";

import { SITE_UPLOAD_EVENT, SITE_USAGE_EVENT } from "./genericObserver.content/observer";

export function parseUsageBytes(detail: unknown): number | undefined {
    if (typeof detail !== "number" || !Number.isFinite(detail) || detail <= 0) {
        return undefined;
    }
    return detail;
}

export function relayUsageEvent(event: Event): void {
    const bytes = parseUsageBytes("detail" in event ? event.detail : undefined);
    if (bytes === undefined) return;

    void sendBackgroundMessage("addUsage", {
        bytes,
        isUpload: event.type === SITE_UPLOAD_EVENT,
    }).catch((err: unknown) => {
        console.error("[usageBridge] Failed to record site usage", err);
    });
}

export default defineContentScript({
    matches: ["<all_urls>"],
    runAt: "document_start",
    allFrames: true,

    main() {
        addEventListener(SITE_USAGE_EVENT, relayUsageEvent);
        addEventListener(SITE_UPLOAD_EVENT, relayUsageEvent);
    },
});
