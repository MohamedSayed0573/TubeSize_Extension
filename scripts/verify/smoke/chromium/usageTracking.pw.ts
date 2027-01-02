import { setTimeout as delay } from "node:timers/promises";

import { inspectDb, readTraffic } from "../../seed";
import { expect, test } from "../helpers/chromiumFixtures";
import {
    expectOnlyUploadsAdded,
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
    const readToday = async () => readTraffic(await inspectDb(serviceWorker), origin);
    await navigateMainPage(target);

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
                message: 'toolbar badge text === "570K"',
            })
            .toBe("570K");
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
        expect(await getBadgeText()).toBe("570K");
    });

    await test.step("an upload to another site gets no CORS preflight from TubeSize", async () => {
        const otherSite = new URL("/__fixture__/upload", origin);
        otherSite.hostname = "localhost";
        const before = await readToday();
        const status = await mainPage.evaluate(
            async (url) =>
                await new Promise<number>((done) => {
                    const request = new XMLHttpRequest();
                    request.open("POST", url);
                    request.addEventListener("loadend", () => done(request.status));
                    request.send("x".repeat(25_000));
                }),
            otherSite.href,
        );
        expect(status).toBe(204);
        await expect
            .poll(readToday, { timeout: 8_000, message: "the upload to another site" })
            .toEqual({ ...before, uploaded: before.uploaded + 25_000 });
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

    await test.step("uploads count as uploaded only, to the byte", async () => {
        await expectOnlyUploadsAdded(mainPage, readToday);
    });
});
