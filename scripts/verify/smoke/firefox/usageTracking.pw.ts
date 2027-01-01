import { setTimeout as delay } from "node:timers/promises";

import { readFirefoxDbAndBadge } from "../../firefox/browser";
import { readTraffic } from "../../seed";
import { expect, test } from "../helpers/firefoxFixtures";
import {
    expectOnlyUploadsAdded,
    USAGE_FLUSH_SETTLE_MS,
    USAGE_SITE_DOWNLOADS,
} from "../helpers/sharedFixtures";

test("usage-tracking", async ({ firefoxSession, mainPage, fixtureTarget, resetUsage }) => {
    await resetUsage();
    const target = fixtureTarget("fixture:usage-site");
    const origin = new URL(target.url).origin;
    const readToday = async () => {
        const snapshot = await readFirefoxDbAndBadge(firefoxSession);
        return { ...readTraffic(snapshot, origin), badge: snapshot.badge };
    };
    await mainPage.goto(target.url, { waitUntil: "domcontentloaded" });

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
            .toEqual({ ...USAGE_SITE_DOWNLOADS, badge: "570K" });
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
        expect(await readToday()).toEqual({ ...USAGE_SITE_DOWNLOADS, badge: "570K" });
    });

    await test.step("uploads count as uploaded only, to the byte", async () => {
        await expectOnlyUploadsAdded(mainPage, readToday);
    });
});
