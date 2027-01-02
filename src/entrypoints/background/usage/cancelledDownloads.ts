import { toPageKey } from "./pageDownloads";
import { isTabWebRequest, type WebRequestDetails } from "./webRequest";

const MATCH_WAIT_MS = 2000;

type FailedRequestDetails = chrome.webRequest.OnErrorOccurredDetails & WebRequestDetails;

interface Waiting {
    key: string;
    settle(isMatched: boolean): void;
}

export interface CancelledDownloadTracker {
    /** Whether a request that no earlier report was matched with failed at this address. */
    didFail(sender: chrome.runtime.MessageSender, url: string): Promise<boolean>;
    stop(): void;
}

function waitIn(waiting: Set<Waiting>, key: string, onSettled?: (isMatched: boolean) => void) {
    const entry: Waiting = {
        key,
        settle(isMatched) {
            clearTimeout(timeoutId);
            waiting.delete(entry);
            onSettled?.(isMatched);
        },
    };
    const timeoutId = setTimeout(() => entry.settle(false), MATCH_WAIT_MS);
    waiting.add(entry);
}

function matchOne(waiting: Set<Waiting>, key: string): boolean {
    for (const entry of waiting) {
        if (entry.key !== key) continue;
        entry.settle(true);
        return true;
    }
    return false;
}

/**
 * Pairs each report of a download that a page stopped with a request that failed. One that was
 * complete by then did not fail, and `webRequest.ts` has counted it.
 */
export function startCancelledDownloadTracking(): CancelledDownloadTracker {
    // Either can come first. A page can stop several parts of one video, at one address, at once.
    const failures = new Set<Waiting>();
    const reports = new Set<Waiting>();

    const onErrorOccurred = (details: FailedRequestDetails) => {
        if (details.fromCache || !isTabWebRequest(details)) return;
        const key = toPageKey(details.tabId, details.frameId, details.url);
        if (!matchOne(reports, key)) waitIn(failures, key);
    };
    chrome.webRequest.onErrorOccurred.addListener(onErrorOccurred, {
        urls: ["<all_urls>"],
        types: ["xmlhttprequest"],
    });

    return {
        async didFail({ tab, frameId }, url) {
            if (tab?.id === undefined || frameId === undefined) return false;
            const key = toPageKey(tab.id, frameId, url);
            if (matchOne(failures, key)) return true;
            return await new Promise<boolean>((resolve) => waitIn(reports, key, resolve));
        },
        stop() {
            chrome.webRequest.onErrorOccurred.removeListener(onErrorOccurred);
            for (const entry of [...failures, ...reports]) entry.settle(false);
        },
    };
}
