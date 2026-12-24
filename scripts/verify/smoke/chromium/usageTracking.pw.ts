import { setTimeout as delay } from "node:timers/promises";

import { inspectDb } from "../../seed";
import { expect, test } from "../helpers/chromiumFixtures";
import { USAGE_FLUSH_SETTLE_MS, USAGE_SITE_EXPECTED_BYTES } from "../helpers/sharedFixtures";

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
    await navigateMainPage(target);

    await mainPage.locator("#btn-all").click();
    await expect(mainPage.locator("#usage-status")).toContainText("Done: 570000 bytes expected");

    await expect
        .poll(async () => (await inspectDb(serviceWorker)).todayUsage[origin], {
            timeout: 8_000,
            message: `todayUsage[${origin}] === ${USAGE_SITE_EXPECTED_BYTES}`,
        })
        .toBe(USAGE_SITE_EXPECTED_BYTES);

    await expect
        .poll(getBadgeText, {
            timeout: 4_000,
            message: 'toolbar badge text === "570K"',
        })
        .toBe("570K");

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
    await expect(mainPage.locator("#usage-status")).toContainText("Blob download 100000 triggered");

    await delay(USAGE_FLUSH_SETTLE_MS);

    const dbAfterDownloads = await inspectDb(serviceWorker);
    expect(
        dbAfterDownloads.todayUsage[origin],
        "Optional downloads permission is not granted, so file and blob downloads must not be counted",
    ).toBe(USAGE_SITE_EXPECTED_BYTES);
    expect(await getBadgeText()).toBe("570K");
});
