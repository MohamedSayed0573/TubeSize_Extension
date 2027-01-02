import { readFirefoxDbAndBadge } from "../../firefox/browser";
import { REALTIME_MODULE_WORKER_EXPECTED_BYTES, REALTIME_WS_EXPECTED_BYTES } from "../../fixtures";
import { readTraffic } from "../../seed";
import { expect, test } from "../helpers/firefoxFixtures";
import { expectPageCounted, REALTIME_WS_AND_WORKER_TRAFFIC } from "../helpers/sharedFixtures";

test("realtime-ws-and-worker", async ({ firefoxSession, mainPage, fixtureTarget, resetUsage }) => {
    await resetUsage();
    const target = fixtureTarget("fixture:realtime-call");
    const origin = new URL(target.url).origin;
    await mainPage.goto(target.url, { waitUntil: "domcontentloaded" });
    let pageBytes = 0;
    const readToday = async () => {
        const snapshot = await readFirefoxDbAndBadge(firefoxSession);
        const { downloaded, uploaded } = readTraffic(snapshot, origin);
        return { downloaded: downloaded - pageBytes, uploaded };
    };
    pageBytes = await expectPageCounted(mainPage, readToday);

    await mainPage.locator("#btn-ws").click();
    await expect(mainPage.locator("#ws-status")).toContainText(
        `WebSocket ${REALTIME_WS_EXPECTED_BYTES} done`,
    );

    await mainPage.locator("#btn-module-worker").click();
    await expect(mainPage.locator("#worker-status")).toContainText(
        `Module worker ${REALTIME_MODULE_WORKER_EXPECTED_BYTES} done`,
    );

    await expect
        .poll(readToday, {
            timeout: 8_000,
            message: `usage of ${origin} after WebSocket + module worker`,
        })
        .toEqual(REALTIME_WS_AND_WORKER_TRAFFIC);
});
