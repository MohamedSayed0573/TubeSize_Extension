import { toOrigin } from "@shared/domain/domain";
import { storage } from "@wxt-dev/storage";

import {
    getContentLength,
    isTabWebRequest,
    resolveRequestTabUrl,
    type WebRequestDetails,
} from "./webRequest";

interface UploadTrackerDeps {
    isTrackingEnabled: () => Promise<boolean> | boolean;
    onUpload: (tabUrl: string, bytes: number, frameUrl?: string) => void;
}

interface PendingUpload {
    bytes: number;
    /**
     * Read when the body is sent. Pages like YouTube switch videos without a reload, and Firefox
     * then keeps reporting the address the page was loaded with as `documentUrl`.
     */
    tabUrl: string | undefined;
}

const ALL_URLS: chrome.webRequest.RequestFilter = { urls: ["<all_urls>"] };

function toStorageKey(requestId: string): `session:${string}` {
    return `session:pendingUpload:${requestId}`;
}

/** The address of the page in the tab when the request was made, even one made by an iframe. */
function getPageUrl(details: WebRequestDetails): string | undefined {
    if (details.type === "main_frame") return undefined;
    return details.frameId === 0 ? details.documentUrl : details.frameAncestors?.at(-1)?.url;
}

async function resolveUploadTabUrl(details: WebRequestDetails): Promise<string | undefined> {
    const tabUrl = await resolveRequestTabUrl(details);
    const pageUrl = getPageUrl(details);
    const pageOrigin = toOrigin(pageUrl ?? "");
    // A page's last beacons often finish after it was closed or replaced by another site.
    if (pageOrigin && (!tabUrl || toOrigin(tabUrl) !== pageOrigin)) return pageUrl;
    return tabUrl;
}

function resolveUploadFrameUrl(details: WebRequestDetails): string | undefined {
    if (details.frameId <= 0) return undefined;
    return details.type === "sub_frame" ? details.url : details.documentUrl;
}

/**
 * Counts uploads by their request `Content-Length`, once the server answers. Firefox only:
 * Chromium hides that header, so there the page-world observer measures uploads instead.
 */
export function startUploadTracking(deps: UploadTrackerDeps): () => void {
    let isStopped = false;
    const pendingUploads = new Map<string, Promise<PendingUpload>>();

    async function rememberUpload(details: WebRequestDetails, bytes: number) {
        const { requestId } = details;
        const upload = resolveUploadTabUrl(details).then((tabUrl) => ({ bytes, tabUrl }));
        pendingUploads.set(requestId, upload);
        const stored = await upload;
        // A long upload can outlive the background page, which stops after 30 idle seconds.
        if (pendingUploads.get(requestId) === upload) {
            await storage.setItem(toStorageKey(requestId), stored);
        }
    }

    async function takeUpload({
        requestId,
        method,
    }: WebRequestDetails): Promise<PendingUpload | undefined> {
        if (method === "GET" || method === "HEAD") return undefined;
        const key = toStorageKey(requestId);
        const upload = pendingUploads.get(requestId);
        if (upload) {
            pendingUploads.delete(requestId);
            void storage.removeItem(key).catch(() => {});
            return await upload;
        }
        const stored = await storage.getItem<PendingUpload>(key);
        // A redirect may have sent the body again in the meantime, and stored that.
        if (stored && !pendingUploads.has(requestId)) await storage.removeItem(key);
        return stored ?? undefined;
    }

    async function commitUpload(details: WebRequestDetails) {
        try {
            const [upload, isEnabled] = await Promise.all([
                takeUpload(details),
                deps.isTrackingEnabled(),
            ]);
            if (!upload?.tabUrl || !isEnabled || isStopped) return;
            deps.onUpload(upload.tabUrl, upload.bytes, resolveUploadFrameUrl(details));
        } catch (err) {
            console.error("Failed to track upload usage:", err);
        }
    }

    const onSendHeaders = (details: chrome.webRequest.OnSendHeadersDetails) => {
        const bytes = getContentLength(details.requestHeaders);
        if (bytes === undefined || !isTabWebRequest(details)) return;
        void rememberUpload(details, bytes).catch(() => {});
    };
    const onAnswered = (details: WebRequestDetails): undefined => {
        void commitUpload(details);
    };
    const onFailed = (details: WebRequestDetails) => {
        void takeUpload(details).catch(() => {});
    };

    const { webRequest } = chrome;
    webRequest.onSendHeaders.addListener(onSendHeaders, ALL_URLS, ["requestHeaders"]);
    // Not `onCompleted`, which never fires when the page stops reading a long response. Fires for
    // redirects too, and a 307 or 308 sends the body again.
    webRequest.onHeadersReceived.addListener(onAnswered, ALL_URLS);
    webRequest.onErrorOccurred.addListener(onFailed, ALL_URLS);

    return () => {
        isStopped = true;
        webRequest.onSendHeaders.removeListener(onSendHeaders);
        webRequest.onHeadersReceived.removeListener(onAnswered);
        webRequest.onErrorOccurred.removeListener(onFailed);
    };
}
