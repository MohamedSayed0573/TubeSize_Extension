import { describe, expect, jest, test } from "bun:test";

import { setTrackingEnabled } from "@shared/domain/trackingPolicy";
import { fakeBrowser } from "@webext-core/fake-browser";

import { getAllSiteUsage } from "@/db";
import { createUsageTracker } from "@/entrypoints/background/usage";

import { fakeWebRequest } from "../../fakeWebRequest";
import { expectDownloadedOnly, makeCompletedDetails, origin, setupUsageHarness } from "./helpers";

const { cleanups } = setupUsageHarness();

const PAGE_URL = "https://example.com/article";

async function setupPage() {
    const tracker = createUsageTracker({ downloads: null });
    cleanups.push(tracker.start());
    const tab = await fakeBrowser.tabs.create({ url: PAGE_URL });
    const respond = (
        overrides: Partial<Parameters<typeof fakeWebRequest.onHeadersReceived.trigger>[0]> = {},
    ) => {
        fakeWebRequest.onHeadersReceived.trigger({
            ...makeCompletedDetails({ tabId: tab.id, type: "main_frame", url: PAGE_URL }),
            responseHeaders: [],
            ...overrides,
        });
    };
    const report = (bytes: number, { url = PAGE_URL, frameId = 0 } = {}) =>
        tracker.recordPageDownload({ tab, frameId, url }, { url, bytes });
    return { tabId: tab.id, tracker, respond, report };
}

describe("page downloads", () => {
    test("counts a page without a Content-Length by the size it reports, once", async () => {
        const { respond, report } = await setupPage();
        respond();
        await report(12_000, { url: `${PAGE_URL}#top` });
        await expectDownloadedOnly({ [origin(PAGE_URL)]: 12_000 });

        jest.useFakeTimers();
        cleanups.push(() => jest.useRealTimers());
        const repeated = report(12_000);
        jest.advanceTimersByTime(2000);
        await repeated;
        await expectDownloadedOnly({ [origin(PAGE_URL)]: 12_000 });
    });

    test("counts a page whose report arrives before its response, as in Firefox", async () => {
        const { respond, report } = await setupPage();
        const reported = report(12_000);
        respond();
        await reported;
        await expectDownloadedOnly({ [origin(PAGE_URL)]: 12_000 });
    });

    test("credits a page that Chrome preloads to its own site, not to the page on screen", async () => {
        const { respond, report } = await setupPage();
        const url = "https://preloaded.example.org/";
        respond({ frameId: 4, url });
        await report(5000, { url, frameId: 4 });
        await expectDownloadedOnly({ [origin(url)]: 5000 });
    });

    test("counts a page while Chrome preloads another one from it", async () => {
        const { tabId, respond, report } = await setupPage();
        const next = { type: "main_frame" as const, url: "https://example.com/next" };
        respond();
        fakeWebRequest.onBeforeRequest.trigger(makeCompletedDetails({ tabId, ...next }));
        respond(next);
        await report(12_000);
        await expectDownloadedOnly({ [origin(PAGE_URL)]: 12_000 });
    });

    test("credits an iframe's page to the site in the tab", async () => {
        const { respond, report } = await setupPage();
        const url = "https://embed.example.net/player";
        respond({ type: "sub_frame", frameId: 7, url });
        await report(5000, { url, frameId: 7 });
        await expectDownloadedOnly({ [origin(PAGE_URL)]: 5000 });
    });

    test("leaves out pages that are counted elsewhere or were not downloaded again", async () => {
        const { respond, report } = await setupPage();
        respond({ responseHeaders: [{ name: "Content-Length", value: "12000" }] });
        await report(12_000);
        const early = report(12_000);
        respond({ responseHeaders: [{ name: "Content-Length", value: "12000" }] });
        await early;
        respond({ statusCode: 304 });
        await report(12_000);
        expect(await getAllSiteUsage()).toEqual([]);
    });

    test("does not mistake the response of the next page for its own", async () => {
        const { respond, report } = await setupPage();
        respond({ url: "https://example.com/next" });
        jest.useFakeTimers();
        cleanups.push(() => jest.useRealTimers());
        const reported = report(12_000);
        jest.advanceTimersByTime(2000);
        await reported;
        expect(await getAllSiteUsage()).toEqual([]);
    });

    test("does not take the response of an earlier visit that was stopped before it loaded", async () => {
        const { tabId, respond, report } = await setupPage();
        respond();
        fakeWebRequest.onBeforeRequest.trigger(
            makeCompletedDetails({ tabId, type: "main_frame", url: PAGE_URL }),
        );
        const reported = report(12_000);
        respond({ responseHeaders: [{ name: "Content-Length", value: "12000" }] });
        await reported;
        expect(await getAllSiteUsage()).toEqual([]);
    });

    test("counts what was read of a download that failed, whichever is heard of first", async () => {
        const { tabId, respond, report } = await setupPage();
        const url = "https://cdn.example.net/video";
        const fail = (overrides: { fromCache?: boolean } = {}) => {
            fakeWebRequest.onErrorOccurred.trigger({
                ...makeCompletedDetails({ tabId, type: "xmlhttprequest", url, ...overrides }),
                error: "net::ERR_ABORTED",
            });
        };
        fail();
        await report(3000, { url });
        const early = report(4000, { url });
        fail();
        await early;
        await expectDownloadedOnly({ [origin(PAGE_URL)]: 7000 });

        jest.useFakeTimers();
        cleanups.push(() => jest.useRealTimers());
        // It was complete, so `webRequest.ts` counted it.
        respond({ type: "xmlhttprequest", url });
        const complete = report(5000, { url });
        jest.advanceTimersByTime(2000);
        await complete;
        fail({ fromCache: true });
        const cached = report(5000, { url });
        jest.advanceTimersByTime(2000);
        await cached;
        fail();
        jest.advanceTimersByTime(2000);
        const late = report(5000, { url });
        jest.advanceTimersByTime(2000);
        await late;
        await expectDownloadedOnly({ [origin(PAGE_URL)]: 7000 });
    });

    test("counts nothing while tracking is paused", async () => {
        const { respond, report } = await setupPage();
        await setTrackingEnabled(false);
        respond();
        await report(12_000);
        expect(await getAllSiteUsage()).toEqual([]);
    });
});
