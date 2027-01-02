import { isAttachmentNavigation } from "./downloadReconciler";
import { getContentLength, isTabWebRequest, type WebRequestDetails } from "./webRequest";

const RESPONSE_WAIT_MS = 2000;

type PageResponseDetails = chrome.webRequest.OnHeadersReceivedDetails & WebRequestDetails;

interface PageResponse {
    /** It has no `Content-Length`, so only the page knows its size. */
    isUnmeasured: boolean;
    isTopLevel: boolean;
}

export interface PageDownloadTracker {
    /** Finds the response that the sender's page was loaded from. Each one is found only once. */
    takeResponse(
        sender: chrome.runtime.MessageSender,
        url: string,
    ): Promise<PageResponse | undefined>;
    stop(): void;
}

// With the URL, because a page that Chrome preloads can briefly use the frame of the open one.
export function toPageKey(tabId: number, frameId: number, url: string): string {
    return `${tabId}:${frameId}:${url.split("#", 1)[0]}`;
}

/**
 * Pairs each page's report of its own size with the response it came from. Pages with a
 * `Content-Length` are counted in `webRequest.ts`.
 */
export function startPageDownloadTracking(): PageDownloadTracker {
    // Firefox sometimes delivers a page's report before its response.
    const responses = new Map<string, PageResponse>();
    const waitingPages = new Map<string, (response?: PageResponse) => void>();

    // A page that was stopped early never reports, so its response must not answer for the next one.
    const onBeforeRequest = ({
        tabId,
        frameId,
        url,
    }: chrome.webRequest.OnBeforeRequestDetails): undefined => {
        responses.delete(toPageKey(tabId, frameId, url));
    };
    const onHeadersReceived = (details: PageResponseDetails): undefined => {
        const pageKey = toPageKey(details.tabId, details.frameId, details.url);
        const isRedirectOrNotModified = details.statusCode >= 300 && details.statusCode < 400;
        const response = {
            isUnmeasured:
                isTabWebRequest(details) &&
                !isRedirectOrNotModified &&
                !isAttachmentNavigation(details) &&
                getContentLength(details.responseHeaders) === undefined,
            isTopLevel: details.type === "main_frame",
        };

        const settle = waitingPages.get(pageKey);
        if (settle) settle(response);
        else responses.set(pageKey, response);
    };
    const onTabRemoved = (tabId: number) => {
        for (const pageKey of responses.keys()) {
            if (pageKey.startsWith(`${tabId}:`)) responses.delete(pageKey);
        }
    };

    const pages: chrome.webRequest.RequestFilter = {
        urls: ["<all_urls>"],
        types: ["main_frame", "sub_frame"],
    };
    chrome.webRequest.onBeforeRequest.addListener(onBeforeRequest, pages);
    chrome.webRequest.onHeadersReceived.addListener(onHeadersReceived, pages, ["responseHeaders"]);
    chrome.tabs.onRemoved.addListener(onTabRemoved);

    return {
        async takeResponse({ tab, frameId }, url) {
            if (tab?.id === undefined || frameId === undefined) return undefined;
            const pageKey = toPageKey(tab.id, frameId, url);

            const response = responses.get(pageKey);
            if (response) {
                responses.delete(pageKey);
                return response;
            }

            waitingPages.get(pageKey)?.();
            return await new Promise<PageResponse | undefined>((resolve) => {
                const settle = (found?: PageResponse) => {
                    clearTimeout(timeoutId);
                    waitingPages.delete(pageKey);
                    resolve(found);
                };
                const timeoutId = setTimeout(settle, RESPONSE_WAIT_MS);
                waitingPages.set(pageKey, settle);
            });
        },
        stop() {
            chrome.webRequest.onBeforeRequest.removeListener(onBeforeRequest);
            chrome.webRequest.onHeadersReceived.removeListener(onHeadersReceived);
            chrome.tabs.onRemoved.removeListener(onTabRemoved);
            for (const settle of waitingPages.values()) settle();
        },
    };
}
