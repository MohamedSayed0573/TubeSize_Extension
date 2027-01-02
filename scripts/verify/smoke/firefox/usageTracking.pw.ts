import { setTimeout as delay } from "node:timers/promises";

import { readFirefoxDbAndBadge } from "../../firefox/browser";
import { installPlatformRoutes, uninstallPlatformRoutes } from "../../fixtures";
import { readTraffic } from "../../seed";
import { expect, test } from "../helpers/firefoxFixtures";
import {
    expectCancelledDownloadsCounted,
    expectCompressedSizeCounted,
    expectOnlyUploadsAdded,
    expectPageCounted,
    expectPagesCountedOnce,
    USAGE_FLUSH_SETTLE_MS,
    USAGE_SITE_DOWNLOADS,
} from "../helpers/sharedFixtures";

test("usage-tracking", async ({ firefoxSession, mainPage, fixtureTarget, resetUsage }) => {
    await resetUsage();
    const target = fixtureTarget("fixture:usage-site");
    const origin = new URL(target.url).origin;
    // Left out of `readToday` once it is counted, so that the steps below see only their own bytes.
    let pageBytes = 0;
    const readToday = async () => {
        const snapshot = await readFirefoxDbAndBadge(firefoxSession);
        const { downloaded, uploaded } = readTraffic(snapshot, origin);
        return { downloaded: downloaded - pageBytes, uploaded, badge: snapshot.badge };
    };
    const downloadsBadge = () =>
        `${((USAGE_SITE_DOWNLOADS.downloaded + pageBytes) / 1000).toFixed(0)}K`;
    await mainPage.goto(target.url, { waitUntil: "domcontentloaded" });

    await test.step("the page's own HTML file is counted", async () => {
        pageBytes = await expectPageCounted(mainPage, readToday);
    });

    await test.step("downloads count as downloaded only", async () => {
        await mainPage.locator("#btn-all").click();
        await expect(mainPage.locator("#usage-status")).toContainText(
            "Done: 570000 bytes expected",
        );

        await expect
            .poll(readToday, {
                timeout: 8_000,
                message: `today's usage of ${origin} and the badge`,
            })
            .toEqual({ ...USAGE_SITE_DOWNLOADS, badge: downloadsBadge() });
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
        expect(await readToday()).toEqual({ ...USAGE_SITE_DOWNLOADS, badge: downloadsBadge() });
    });

    await test.step("compressed responses count at their downloaded size", async () => {
        // While Playwright intercepts requests, Firefox gives the sizes of a worker's responses as 0.
        await uninstallPlatformRoutes(firefoxSession.context);
        await expectCompressedSizeCounted(mainPage, readToday);
        await installPlatformRoutes(firefoxSession.context);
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
