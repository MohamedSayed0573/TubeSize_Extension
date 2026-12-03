import { describe, expect, test } from "bun:test";

import { createFakeWebRequestEvent, fakeWebRequest } from "./fakeWebRequest";

describe("createFakeWebRequestEvent", () => {
    test("tracks listeners, filters trigger by types and tabId, snapshots during trigger, and exposes registrations", () => {
        const event = createFakeWebRequestEvent<{
            type: chrome.webRequest.OnBeforeRequestDetails["type"];
            tabId: number;
            url: string;
        }>();
        const received: string[] = [];

        const frameListener = (details: { url: string }) => {
            received.push(`frame:${details.url}`);
            event.removeListener(frameListener);
        };
        const tabListener = (details: { url: string }) => {
            received.push(`tab:${details.url}`);
        };

        event.addListener(
            frameListener,
            { urls: ["<all_urls>"], types: ["main_frame", "sub_frame"] },
            ["responseHeaders"],
        );
        event.addListener(tabListener, { urls: ["<all_urls>"], tabId: 7 });

        expect(event.hasListeners()).toBe(true);
        expect(event.hasListener(frameListener)).toBe(true);
        expect(event.getRegistrations()).toEqual([
            {
                filter: { urls: ["<all_urls>"], types: ["main_frame", "sub_frame"] },
                extraInfoSpec: ["responseHeaders"],
            },
            {
                filter: { urls: ["<all_urls>"], tabId: 7 },
            },
        ]);

        // Non-matching type and tabId -> neither fires
        event.trigger({ type: "xmlhttprequest", tabId: 1, url: "https://example.com/a" });
        expect(received).toEqual([]);

        // Matches both; frameListener removes itself during trigger without skipping tabListener
        event.trigger({ type: "main_frame", tabId: 7, url: "https://example.com/b" });
        expect(received).toEqual(["frame:https://example.com/b", "tab:https://example.com/b"]);
        expect(event.hasListener(frameListener)).toBe(false);
        expect(event.hasListener(tabListener)).toBe(true);

        event.removeAllListeners();
        expect(event.hasListeners()).toBe(false);
        expect(event.getRegistrations()).toEqual([]);
    });

    test("attaches fakeWebRequest to chrome.webRequest and resets between tests", () => {
        expect(chrome.webRequest.onBeforeRequest).toBe(
            fakeWebRequest.onBeforeRequest as unknown as typeof chrome.webRequest.onBeforeRequest,
        );
        expect(chrome.webRequest.onCompleted).toBe(
            fakeWebRequest.onCompleted as unknown as typeof chrome.webRequest.onCompleted,
        );
        expect(fakeWebRequest.onBeforeRequest.hasListeners()).toBe(false);
        expect(fakeWebRequest.onCompleted.hasListeners()).toBe(false);
    });
});
