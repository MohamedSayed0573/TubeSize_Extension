import { describe, expect, jest, test } from "bun:test";

import { fakeBrowser } from "@webext-core/fake-browser";

import { getAllSiteUsage } from "@/db";
import { createUsageTracker } from "@/entrypoints/background/usage";

import { fakeWebRequest } from "../../fakeWebRequest";
import { expectDownloadedOnly, makeCompletedDetails, origin, setupUsageHarness } from "./helpers";

const { cleanups } = setupUsageHarness();

const PAGE_URL = "https://example.com/watch";
const VIDEO_URL = "https://cdn.example.net/video";

async function setupPage() {
    const tracker = createUsageTracker({ downloads: null });
    cleanups.push(tracker.start());
    const tab = await fakeBrowser.tabs.create({ url: PAGE_URL });
    const sender = { tab, frameId: 0, url: PAGE_URL };
    const fail = (overrides: Partial<chrome.webRequest.OnErrorOccurredDetails> = {}) => {
        fakeWebRequest.onErrorOccurred.trigger({
            ...makeCompletedDetails({ tabId: tab.id, type: "xmlhttprequest", url: VIDEO_URL }),
            error: "net::ERR_ABORTED",
            ...overrides,
        });
    };
    const report = (bytes: number, url = VIDEO_URL) =>
        tracker.recordCancelledDownload(sender, { url, bytes });
    return { tabId: tab.id, tracker, sender, fail, report };
}

describe("downloads that a page stopped", () => {
    test("count by what was read, whether the failure or the report is heard of first", async () => {
        const { fail, report } = await setupPage();
        fail();
        await report(3000, `${VIDEO_URL}#t=10`);
        const early = report(4000);
        fail();
        await early;
        await expectDownloadedOnly({ [origin(PAGE_URL)]: 7000 });
    });

    test("all count when several from one address stop together", async () => {
        const { fail, report } = await setupPage();
        for (let i = 0; i < 3; i++) fail();
        await Promise.all([report(100), report(200), report(300)]);
        const early = [report(1000), report(2000), report(3000)];
        for (let i = 0; i < 3; i++) fail();
        await Promise.all(early);
        await expectDownloadedOnly({ [origin(PAGE_URL)]: 6600 });
    });

    test("count nothing when complete, from the cache, or when the failure is an old one", async () => {
        const { fail, report } = await setupPage();
        jest.useFakeTimers();
        cleanups.push(() => jest.useRealTimers());
        const reportAlone = async () => {
            const reported = report(5000);
            jest.advanceTimersByTime(2000);
            await reported;
        };
        await reportAlone();
        fail();
        await jest.advanceTimersByTimeAsync(2000);
        await reportAlone();
        fail({ fromCache: true });
        fail({ url: "https://cdn.example.net/other" });
        await reportAlone();
        expect(await getAllSiteUsage()).toEqual([]);
    });

    test("leave the page's own HTML file at the same address counted once", async () => {
        const { tabId, tracker, sender, fail, report } = await setupPage();
        fakeWebRequest.onHeadersReceived.trigger({
            ...makeCompletedDetails({ tabId, type: "main_frame", url: PAGE_URL }),
            responseHeaders: [],
        });
        const stopped = report(2000, PAGE_URL);
        await tracker.recordPageDownload(sender, { url: PAGE_URL, bytes: 5000 });
        fail({ url: PAGE_URL });
        await stopped;
        await expectDownloadedOnly({ [origin(PAGE_URL)]: 7000 });
    });
});
