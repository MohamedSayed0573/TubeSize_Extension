import { setTimeout as delay } from "node:timers/promises";

import { readFirefoxDbAndBadge } from "../../firefox/browser";
import { expect, test } from "../helpers/firefoxFixtures";
import { USAGE_FLUSH_SETTLE_MS, USAGE_SITE_EXPECTED_BYTES } from "../helpers/sharedFixtures";

test("usage-tracking", async ({ firefoxSession, mainPage, fixtureTarget, resetUsage }) => {
    await resetUsage();
    const target = fixtureTarget("fixture:usage-site");
    const origin = new URL(target.url).origin;
    await mainPage.goto(target.url, { waitUntil: "domcontentloaded" });
    await mainPage.locator("#btn-all").click();
    await expect(mainPage.locator("#usage-status")).toContainText("Done: 570000 bytes expected");

    await expect
        .poll(
            async () => {
                const snap = await readFirefoxDbAndBadge(firefoxSession);
                return { bytes: snap.todayUsage[origin], badge: snap.badge };
            },
            {
                timeout: 8_000,
                message: `todayUsage[${origin}] === ${USAGE_SITE_EXPECTED_BYTES} and badge === "570K"`,
            },
        )
        .toEqual({ bytes: USAGE_SITE_EXPECTED_BYTES, badge: "570K" });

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
    const snap2 = await readFirefoxDbAndBadge(firefoxSession);
    expect(snap2.todayUsage[origin]).toBe(USAGE_SITE_EXPECTED_BYTES);
    expect(snap2.badge).toBe("570K");
});
