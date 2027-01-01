import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { toVideoKey } from "@shared/domain/platformUrl";
import { setTrackingEnabled } from "@shared/domain/trackingPolicy";
import { fakeBrowser } from "@webext-core/fake-browser";

import { getAllSiteUsage, getAllWatchHistory } from "@/db";
import { createUsageTracker } from "@/entrypoints/background/usage";
import type { WebRequestDetails } from "@/entrypoints/background/usage/webRequest";

import { fakeWebRequest } from "../../fakeWebRequest";
import { waitFor } from "../../waitFor";
import { makeCompletedDetails, origin, setupUsageHarness } from "./helpers";

const { cleanups } = setupUsageHarness();

const PAGE_URL = "https://example.com/album";

const watchUrl = (id: string) => `https://www.youtube.com/watch?v=${id}`;

beforeEach(() => {
    process.env.FIREFOX = "true";
});

afterEach(() => {
    delete process.env.FIREFOX;
});

function startTracker() {
    const tracker = createUsageTracker({ downloads: null, recordMetadata: async () => {} });
    const stop = tracker.start();
    cleanups.push(stop);
    return { tracker, stop };
}

async function openTab(url = PAGE_URL): Promise<number> {
    const tab = await fakeBrowser.tabs.create({ url });
    return tab.id!;
}

function upload(tabId: number, overrides: Partial<WebRequestDetails> = {}) {
    const details = makeCompletedDetails({
        tabId,
        method: "POST",
        type: "xmlhttprequest",
        url: "https://api.example.net/photos",
        documentUrl: PAGE_URL,
        ...overrides,
    });
    return {
        send(contentLength?: string) {
            fakeWebRequest.onSendHeaders.trigger({
                ...details,
                requestHeaders:
                    contentLength === undefined
                        ? []
                        : [{ name: "Content-Length", value: contentLength }],
            });
        },
        answer: () => fakeWebRequest.onHeadersReceived.trigger(details),
        fail: () =>
            fakeWebRequest.onErrorOccurred.trigger({ ...details, error: "NS_BINDING_ABORTED" }),
    };
}

async function expectUsage(
    tracker: { flush(): Promise<void> },
    usage: Record<string, number>,
    uploads = usage,
): Promise<void> {
    await waitFor(async () => {
        await tracker.flush();
        const [today] = await getAllSiteUsage();
        expect(today?.usage).toEqual(usage);
        expect(today?.uploads).toEqual(uploads);
    });
}

describe("Firefox upload tracking", () => {
    test("counts an upload for the page's site once the server has answered", async () => {
        const { tracker } = startTracker();
        const request = upload(await openTab());

        request.send("50000");
        await tracker.flush();
        expect(await getAllSiteUsage()).toEqual([]);

        request.answer();
        await expectUsage(tracker, { [origin(PAGE_URL)]: 50_000 });

        // The page stops reading the response.
        request.fail();
        await tracker.flush();
        await expectUsage(tracker, { [origin(PAGE_URL)]: 50_000 });
    });

    test("counts the body and the response of the same request", async () => {
        const { tracker } = startTracker();
        const tabId = await openTab();
        const request = upload(tabId);
        request.send("300");
        request.answer();
        fakeWebRequest.onCompleted.trigger(
            makeCompletedDetails({
                tabId,
                method: "POST",
                documentUrl: PAGE_URL,
                responseHeaders: [{ name: "Content-Length", value: "20" }],
            }),
        );
        await expectUsage(tracker, { [origin(PAGE_URL)]: 320 }, { [origin(PAGE_URL)]: 300 });
    });

    test("counts every time a redirect makes the browser send the body again", async () => {
        const { tracker } = startTracker();
        const request = upload(await openTab());
        request.send("1000");
        request.answer();
        request.send("1000");
        request.answer();
        await expectUsage(tracker, { [origin(PAGE_URL)]: 2_000 });
    });

    test("ignores failed uploads, requests without a body size, and requests outside web tabs", async () => {
        const { tracker } = startTracker();
        const tabId = await openTab();

        const failed = upload(tabId, { requestId: "failed" });
        failed.send("1000");
        failed.fail();
        failed.answer();

        for (const [index, contentLength] of [undefined, "0", "-5", "abc"].entries()) {
            const request = upload(tabId, { requestId: `invalid-${index}` });
            request.send(contentLength);
            request.answer();
        }
        for (const [index, overrides] of [
            { tabId: -1 },
            { documentUrl: "moz-extension://1234/dashboard.html" },
        ].entries()) {
            const request = upload(tabId, { requestId: `outside-${index}`, ...overrides });
            request.send("1000");
            request.answer();
        }

        const counted = upload(tabId, { requestId: "counted" });
        counted.send("7");
        counted.answer();
        await expectUsage(tracker, { [origin(PAGE_URL)]: 7 });
    });

    test("counts an upload that finishes after the background page restarted", async () => {
        const request = upload(await openTab());
        const { stop } = startTracker();
        request.send("4000000");
        await waitFor(async () => {
            expect(Object.keys(await fakeBrowser.storage.session.get())).toHaveLength(1);
        });
        stop();

        const { tracker } = startTracker();
        request.answer();
        await expectUsage(tracker, { [origin(PAGE_URL)]: 4_000_000 });
        await waitFor(async () => {
            expect(await fakeBrowser.storage.session.get()).toEqual({});
        });
    });

    test("keeps a body that is sent again while the background page reads what it stored before restarting", async () => {
        const request = upload(await openTab());
        const { stop } = startTracker();
        request.send("1000");
        await waitFor(async () => {
            expect(Object.keys(await fakeBrowser.storage.session.get())).toHaveLength(1);
        });
        stop();

        const restarted = startTracker();
        request.answer();
        request.send("1000");
        await expectUsage(restarted.tracker, { [origin(PAGE_URL)]: 1_000 });
        restarted.stop();

        const { tracker } = startTracker();
        request.answer();
        await expectUsage(tracker, { [origin(PAGE_URL)]: 2_000 });
    });

    test("credits the last beacons of a page and its iframes to that page after its tab closed or moved to another site", async () => {
        const { tracker } = startTracker();
        const movedTabId = await openTab("https://elsewhere.example/");
        for (const [requestId, tabId] of [
            ["moved", movedTabId],
            ["closed", 999_999],
        ] as const) {
            const beacon = upload(tabId, { requestId, type: "ping" });
            beacon.send("100");
            beacon.answer();
        }
        const fromIframe = upload(movedTabId, {
            requestId: "iframe",
            type: "ping",
            frameId: 5,
            documentUrl: "https://ads.example.net/frame",
            frameAncestors: [{ url: "https://widgets.example.net/" }, { url: PAGE_URL }],
        });
        fromIframe.send("30");
        fromIframe.answer();
        await expectUsage(tracker, { [origin(PAGE_URL)]: 230 });
    });

    test("credits a submitted form to the site that receives it", async () => {
        const { tracker } = startTracker();
        const form = upload(await openTab(), {
            type: "main_frame",
            url: "https://uploads.example.org/submit",
            documentUrl: undefined,
        });
        form.send("9000");
        form.answer();
        await expectUsage(tracker, { [origin("https://uploads.example.org")]: 9_000 });
    });

    test("credits uploads on a watch page, or from an embedded player, to the video", async () => {
        const { tracker } = startTracker();
        const videoPageUrl = watchUrl("dQw4w9WgXcQ");
        const watch = upload(await openTab(videoPageUrl), {
            requestId: "watch",
            documentUrl: videoPageUrl,
        });
        watch.send("100");
        watch.answer();
        const embed = upload(await openTab(), {
            requestId: "embed",
            frameId: 3,
            documentUrl: "https://www.youtube.com/embed/bHQqvYy5KYo",
        });
        embed.send("30");
        embed.answer();

        await expectUsage(tracker, {
            [origin(videoPageUrl)]: 100,
            [origin(PAGE_URL)]: 30,
        });
        expect((await getAllWatchHistory())[0]?.videos).toEqual({
            [toVideoKey("youtube", "dQw4w9WgXcQ")]: 100,
            [toVideoKey("youtube", "bHQqvYy5KYo")]: 30,
        });
    });

    test("credits an upload to the video that was open when it started, after switching videos without a reload", async () => {
        const { tracker } = startTracker();
        const tabId = await openTab(watchUrl("dQw4w9WgXcQ"));
        // Firefox keeps reporting the address the page was loaded with.
        const documentUrl = watchUrl("dQw4w9WgXcQ");
        const first = upload(tabId, { requestId: "first", documentUrl });
        first.send("100");
        await waitFor(async () => {
            expect(Object.keys(await fakeBrowser.storage.session.get())).toHaveLength(1);
        });
        await fakeBrowser.tabs.update(tabId, { url: watchUrl("bHQqvYy5KYo") });
        first.answer();
        const second = upload(tabId, { requestId: "second", documentUrl });
        second.send("30");
        second.answer();

        await expectUsage(tracker, { [origin(documentUrl)]: 130 });
        expect((await getAllWatchHistory())[0]?.videos).toEqual({
            [toVideoKey("youtube", "dQw4w9WgXcQ")]: 100,
            [toVideoKey("youtube", "bHQqvYy5KYo")]: 30,
        });
    });

    test("counts nothing while tracking is paused, and counts again once it resumes", async () => {
        await setTrackingEnabled(false);
        const { tracker } = startTracker();
        const tabId = await openTab();
        const paused = upload(tabId);
        paused.send("1000");
        paused.answer();
        await waitFor(async () => {
            expect(await fakeBrowser.storage.session.get()).toEqual({});
        });

        await setTrackingEnabled(true);
        const resumed = upload(tabId, { requestId: "resumed" });
        resumed.send("7");
        resumed.answer();
        await expectUsage(tracker, { [origin(PAGE_URL)]: 7 });
    });
});

test("Chromium leaves uploads to the page, even if a request did show its Content-Length", async () => {
    delete process.env.FIREFOX;
    startTracker();
    expect(fakeWebRequest.onSendHeaders.hasListeners()).toBe(false);
});
