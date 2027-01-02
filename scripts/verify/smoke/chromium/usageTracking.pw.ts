import { setTimeout as delay } from "node:timers/promises";

import { inspectDb, readTraffic } from "../../seed";
import { expect, test } from "../helpers/chromiumFixtures";
import {
    expectCancelledDownloadsCounted,
    expectCompressedSizeCounted,
    expectOnlyUploadsAdded,
    expectPageCounted,
    expectPagesCountedOnce,
    USAGE_FLUSH_SETTLE_MS,
    USAGE_SITE_DOWNLOADS,
} from "../helpers/sharedFixtures";

test("usage-tracking", async ({
    mainPage,
    serviceWorker,
    fixtureTarget,
    navigateMainPage,
    getBadgeText,
    resetUsage,
}) => {
    await resetUsage("empty");
    await serviceWorker.evaluate(async () => {
        await chrome.storage.sync.set({
            language: "en",
            advancedView: false,
        });
    });

    const target = fixtureTarget("fixture:usage-site");
    const origin = new URL(target.url).origin;
    // Left out of `readToday` once it is counted, so that the steps below see only their own bytes.
    let pageBytes = 0;
    const readToday = async () => {
        const { downloaded, uploaded } = readTraffic(await inspectDb(serviceWorker), origin);
        return { downloaded: downloaded - pageBytes, uploaded };
    };
    const downloadsBadge = () =>
        `${((USAGE_SITE_DOWNLOADS.downloaded + pageBytes) / 1000).toFixed(0)}K`;
    await navigateMainPage(target);

    await test.step("the page's own HTML file is counted", async () => {
        pageBytes = await expectPageCounted(mainPage, readToday);
    });

    await test.step("downloads count as downloaded only", async () => {
        await mainPage.locator("#btn-all").click();
        await expect(mainPage.locator("#usage-status")).toContainText(
            "Done: 570000 bytes expected",
        );

        await expect
            .poll(readToday, { timeout: 8_000, message: `today's usage of ${origin}` })
            .toEqual(USAGE_SITE_DOWNLOADS);

        await expect
            .poll(getBadgeText, {
                timeout: 4_000,
                message: "toolbar badge text",
            })
            .toBe(downloadsBadge());
    });

    await test.step("browser file downloads are not counted", async () => {
        const [fileDownload] = await Promise.all([
            mainPage.waitForEvent("download", { timeout: 5_000 }),
            mainPage.locator("#btn-download").click(),
        ]);
        expect(await fileDownload.failure()).toBeNull();
        await expect(mainPage.locator("#usage-status")).toContainText("Download 200000 triggered");

        const [blobDownload] = await Promise.all([
            mainPage.waitForEvent("download", { timeout: 5_000 }),
            mainPage.locator("#btn-blob-download").click(),
        ]);
        expect(await blobDownload.failure()).toBeNull();
        await expect(mainPage.locator("#usage-status")).toContainText(
            "Blob download 100000 triggered",
        );

        await delay(USAGE_FLUSH_SETTLE_MS);

        expect(
            await readToday(),
            "Optional downloads permission is not granted, so file and blob downloads must not be counted",
        ).toEqual(USAGE_SITE_DOWNLOADS);
        expect(await getBadgeText()).toBe(downloadsBadge());
    });

    await test.step("an upload counts while it is sent, and keeps what was sent when cancelled", async () => {
        const size = 20_000_000;
        const before = await readToday();
        const readUploaded = async () => (await readToday()).uploaded - before.uploaded;
        const network = await mainPage.context().newCDPSession(mainPage);
        await network.send("Network.enable");
        await network.send("Network.emulateNetworkConditions", {
            offline: false,
            latency: 0,
            downloadThroughput: -1,
            uploadThroughput: 1_000_000,
        });
        const upload = await mainPage.evaluateHandle((bytes) => {
            const request = new XMLHttpRequest();
            const state = { request, sent: 0 };
            request.upload.addEventListener("progress", (event) => {
                state.sent = event.loaded;
            });
            request.open("POST", "/__fixture__/upload");
            request.send(new Uint8Array(bytes));
            return state;
        }, size);

        await expect
            .poll(readUploaded, { timeout: 8_000, message: "bytes counted during the upload" })
            .toBeGreaterThan(0);
        const sent = await upload.evaluate((state) => {
            state.request.abort();
            return state.sent;
        });
        await network.detach();

        expect(sent).toBeLessThan(size);
        await expect
            .poll(readUploaded, { timeout: 8_000, message: "bytes counted after cancelling" })
            .toBe(sent);
    });

    await test.step("compressed responses count at their downloaded size", async () => {
        await expectCompressedSizeCounted(mainPage, readToday);
    });

    await test.step("the part of a stopped download that arrived counts", async () => {
        await expectCancelledDownloadsCounted(mainPage, readToday);
    });

    await test.step("uploads count as uploaded only, to the byte", async () => {
        await expectOnlyUploadsAdded(mainPage, readToday);
    });

    await test.step("pages and iframes count once, with or without a stated size", async () => {
        await expectPagesCountedOnce(mainPage, readToday);
    });
});
