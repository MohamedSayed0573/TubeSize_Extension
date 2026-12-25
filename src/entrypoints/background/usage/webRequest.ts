import { getTrackingEnabled } from "@shared/domain/trackingPolicy";
import { isFirefox } from "@shared/extension/browser";

import { MAX_SAFE_BYTES } from "@/db";

import { isAttachmentNavigation } from "./downloadReconciler";
import { isExtensionUrl } from "./ingestion";

const CONTENT_LENGTH_HEADER = "content-length";
const NO_TAB_ID = -1;

// Chrome reports `initiator` (already an origin); Firefox has no `initiator`
// and reports `originUrl`/`documentUrl` (full URLs) instead.
interface FirefoxRequestUrls {
    originUrl?: string;
    documentUrl?: string;
    /** From the parent frame up to the top frame. Empty for a request of the top frame. */
    frameAncestors?: Array<{ url: string }>;
}

export type CompletedRequestDetails = chrome.webRequest.OnCompletedDetails & FirefoxRequestUrls;

export type WebRequestDetails = chrome.webRequest.WebRequestDetails & FirefoxRequestUrls;

export type GetFrameFn = (
    details: chrome.webNavigation.GetFrameDetails,
) => Promise<chrome.webNavigation.GetFrameResultDetails | null>;

export interface WebRequestTrackerDeps {
    getFrame?: GetFrameFn | null;
    isTrackingEnabled?: () => Promise<boolean> | boolean;
    isDownloadRequest: (details: CompletedRequestDetails) => boolean;
    onUsage: (tabUrl: string, bytes: number, frameUrl?: string) => void;
}

export function isTabWebRequest(details: WebRequestDetails): boolean {
    return !(
        details.tabId === NO_TAB_ID ||
        isExtensionUrl(details.url) ||
        isExtensionUrl(details.initiator) ||
        isExtensionUrl(details.originUrl) ||
        isExtensionUrl(details.documentUrl)
    );
}

function isCountableRequest(details: CompletedRequestDetails): boolean {
    return !(
        !isTabWebRequest(details) ||
        details.fromCache ||
        details.method === "HEAD" ||
        isAttachmentNavigation(details)
    );
}

function toWireBytes(value: string | undefined): number | undefined {
    if (!value) return undefined;

    const bytes = Number(value);
    return Number.isFinite(bytes) && bytes > 0 && bytes <= MAX_SAFE_BYTES ? bytes : undefined;
}

export function getContentLength(
    headers: chrome.webRequest.HttpHeader[] | undefined,
): number | undefined {
    const header = headers?.find(
        (candidate) => candidate.name.toLowerCase() === CONTENT_LENGTH_HEADER,
    );
    return toWireBytes(header?.value);
}

export async function resolveRequestTabUrl(
    details: WebRequestDetails,
): Promise<string | undefined> {
    if (details.type === "main_frame") {
        return isExtensionUrl(details.url) ? undefined : details.url;
    }

    let tab: chrome.tabs.Tab | undefined;
    try {
        tab = await chrome.tabs.get(details.tabId);
    } catch {
        return undefined;
    }

    const tabUrl = tab?.url;
    if (!tabUrl || isExtensionUrl(tabUrl)) return undefined;
    return tabUrl;
}

export function startWebRequestTracking(deps: WebRequestTrackerDeps): () => void {
    const isTrackingEnabled = deps.isTrackingEnabled ?? getTrackingEnabled;
    let isStopped = false;

    async function resolveRequestFrameUrl(
        details: CompletedRequestDetails,
    ): Promise<string | undefined> {
        if (details.frameId <= 0) return undefined;
        if (details.type === "sub_frame") return details.url;
        if (details.documentUrl) return details.documentUrl;
        if (deps.getFrame === null) return undefined;

        const getFrame: GetFrameFn | undefined =
            deps.getFrame ??
            (chrome.webNavigation?.getFrame
                ? (query) => chrome.webNavigation.getFrame(query)
                : undefined);
        if (!getFrame) return undefined;

        try {
            const frame = await getFrame(
                details.documentId
                    ? { documentId: details.documentId }
                    : { tabId: details.tabId, frameId: details.frameId },
            );
            return frame?.url || undefined;
        } catch {
            return undefined;
        }
    }

    async function trackRequest(details: CompletedRequestDetails) {
        try {
            if (!isCountableRequest(details)) return;
            const bytes = getContentLength(details.responseHeaders);
            if (bytes === undefined) return;

            if (!(await isTrackingEnabled())) return;
            if (isStopped) return;

            const [tabUrl, frameUrl] = await Promise.all([
                resolveRequestTabUrl(details),
                resolveRequestFrameUrl(details),
            ]);
            if (isStopped || !tabUrl) return;

            if (deps.isDownloadRequest(details)) return;

            deps.onUsage(tabUrl, bytes, frameUrl);
        } catch (err) {
            console.error("Failed to track request usage:", err);
        }
    }

    const onRequestCompleted = (details: CompletedRequestDetails) => {
        void trackRequest(details);
    };

    // `extraHeaders` is Chromium-only; Firefox rejects it.
    chrome.webRequest.onCompleted.addListener(
        onRequestCompleted,
        { urls: ["<all_urls>"] },
        isFirefox() ? ["responseHeaders"] : ["responseHeaders", "extraHeaders"],
    );

    return () => {
        isStopped = true;
        chrome.webRequest.onCompleted.removeListener(onRequestCompleted);
    };
}
