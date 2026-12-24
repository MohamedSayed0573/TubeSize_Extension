import { spyOn } from "bun:test";

function deliver(
    _tabId: number,
    message: unknown,
    _options: unknown,
    callback: (response: unknown) => void,
): void {
    chrome.runtime.sendMessage(message, callback);
}

/**
 * fake-browser leaves `tabs.sendMessage` unimplemented. Delivers tab messages to the
 * `onTabMessage` listeners registered in the test. Returns a function that undoes the stub.
 */
export function deliverTabMessages(): () => void {
    const spy = spyOn(chrome.tabs, "sendMessage").mockImplementation(
        deliver as unknown as typeof chrome.tabs.sendMessage,
    );
    return () => spy.mockRestore();
}
