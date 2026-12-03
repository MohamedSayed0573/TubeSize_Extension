import { fakeBrowser } from "@webext-core/fake-browser";

type WebRequestDetailsBase = Pick<chrome.webRequest.OnBeforeRequestDetails, "type" | "tabId">;

type WebRequestRegistration = {
    filter: chrome.webRequest.RequestFilter;
    extraInfoSpec?: string[];
};

interface FakeWebRequestEvent<TDetails extends WebRequestDetailsBase> {
    addListener(
        callback: (details: TDetails) => unknown,
        filter: chrome.webRequest.RequestFilter,
        extraInfoSpec?: string[],
    ): void;
    removeListener(callback: (details: TDetails) => unknown): void;
    hasListener(callback: (details: TDetails) => unknown): boolean;
    hasListeners(): boolean;
    removeAllListeners(): void;
    trigger(details: TDetails): void;
    getRegistrations(): WebRequestRegistration[];
}

function matchesFilter(
    filter: chrome.webRequest.RequestFilter,
    details: WebRequestDetailsBase,
): boolean {
    if (filter.types !== undefined && !filter.types.includes(details.type)) {
        return false;
    }
    if (filter.tabId !== undefined && filter.tabId !== details.tabId) {
        return false;
    }
    return true;
}

export function createFakeWebRequestEvent<
    TDetails extends WebRequestDetailsBase,
>(): FakeWebRequestEvent<TDetails> {
    const listeners = new Map<(details: TDetails) => unknown, WebRequestRegistration>();

    return {
        addListener(callback, filter, extraInfoSpec) {
            listeners.set(callback, {
                filter,
                ...(extraInfoSpec === undefined ? {} : { extraInfoSpec }),
            });
        },
        removeListener(callback) {
            listeners.delete(callback);
        },
        hasListener(callback) {
            return listeners.has(callback);
        },
        hasListeners() {
            return listeners.size > 0;
        },
        removeAllListeners() {
            listeners.clear();
        },
        trigger(details) {
            for (const [callback, { filter }] of Array.from(listeners)) {
                if (matchesFilter(filter, details)) {
                    callback(details);
                }
            }
        },
        getRegistrations() {
            return [...listeners.values()];
        },
    };
}

export const fakeWebRequest = {
    onBeforeRequest: createFakeWebRequestEvent<chrome.webRequest.OnBeforeRequestDetails>(),
    onCompleted: createFakeWebRequestEvent<chrome.webRequest.OnCompletedDetails>(),
};

export function installFakeWebRequest(): void {
    fakeWebRequest.onBeforeRequest.removeAllListeners();
    fakeWebRequest.onCompleted.removeAllListeners();

    const webRequest = fakeBrowser.webRequest as unknown as {
        onBeforeRequest: FakeWebRequestEvent<chrome.webRequest.OnBeforeRequestDetails>;
        onCompleted: FakeWebRequestEvent<chrome.webRequest.OnCompletedDetails>;
    };
    webRequest.onBeforeRequest = fakeWebRequest.onBeforeRequest;
    webRequest.onCompleted = fakeWebRequest.onCompleted;
}
