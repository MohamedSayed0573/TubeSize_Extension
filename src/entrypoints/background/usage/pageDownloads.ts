import { isAttachmentNavigation } from "./downloadReconciler";
import { getContentLength, isTabWebRequest, type WebRequestDetails } from "./webRequest";

const HTTP_NOT_MODIFIED = 304;
const RESPONSE_WAIT_MS = 2000;

type PageResponseDetails = chrome.webRequest.OnHeadersReceivedDetails & WebRequestDetails;

interface PageResponse {
    url: string;
    isUnmeasured: boolean;
}

interface WaitingPage {
    url: string;
    settle: (isUnmeasured: boolean) => void;
}

export interface PageDownloadTracker {
    /** Whether the page loaded from `url` has no `Content-Length`, so only it knows its size. */
    isUnmeasured(sender: chrome.runtime.MessageSender, url: string): Promise<boolean>;
    stop(): void;
}

function withoutHash(url: string): string {
    return url.split("#", 1)[0] ?? url;
}

/**
 * Pairs each page's report of its own size with the response it came from. Pages with a
 * `Content-Length` are counted in `webRequest.ts`.
 */
export function startPageDownloadTracking(): PageDownloadTracker {
    // By tab and frame. Firefox sometimes delivers a page's report before its response.
    const responses = new Map<string, PageResponse>();
    const waitingPages = new Map<string, WaitingPage>();

    // A page that was stopped early never reports, so its response must not answer for the next one.
    const onBeforeRequest = ({
        tabId,
        frameId,
    }: chrome.webRequest.OnBeforeRequestDetails): undefined => {
        responses.delete(`${tabId}:${frameId}`);
    };
    const onHeadersReceived = (details: PageResponseDetails): undefined => {
        const frameKey = `${details.tabId}:${details.frameId}`;
        const url = withoutHash(details.url);
        const isUnmeasured =
            isTabWebRequest(details) &&
            details.statusCode !== HTTP_NOT_MODIFIED &&
            !isAttachmentNavigation(details) &&
            getContentLength(details.responseHeaders) === undefined;

        const waiting = waitingPages.get(frameKey);
        if (waiting?.url === url) waiting.settle(isUnmeasured);
        else responses.set(frameKey, { url, isUnmeasured });
    };
    const onTabRemoved = (tabId: number) => {
        for (const frameKey of responses.keys()) {
            if (frameKey.startsWith(`${tabId}:`)) responses.delete(frameKey);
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
        async isUnmeasured({ tab, frameId }, pageUrl) {
            if (tab?.id === undefined || frameId === undefined) return false;
            const frameKey = `${tab.id}:${frameId}`;
            const url = withoutHash(pageUrl);

            const response = responses.get(frameKey);
            if (response?.url === url) {
                responses.delete(frameKey);
                return response.isUnmeasured;
            }

            waitingPages.get(frameKey)?.settle(false);
            return await new Promise<boolean>((resolve) => {
                const settle = (isUnmeasured: boolean) => {
                    clearTimeout(timeoutId);
                    waitingPages.delete(frameKey);
                    resolve(isUnmeasured);
                };
                const timeoutId = setTimeout(() => settle(false), RESPONSE_WAIT_MS);
                waitingPages.set(frameKey, { url, settle });
            });
        },
        stop() {
            chrome.webRequest.onBeforeRequest.removeListener(onBeforeRequest);
            chrome.webRequest.onHeadersReceived.removeListener(onHeadersReceived);
            chrome.tabs.onRemoved.removeListener(onTabRemoved);
            for (const { settle } of waitingPages.values()) settle(false);
        },
    };
}
