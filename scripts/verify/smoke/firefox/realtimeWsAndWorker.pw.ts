import { readFirefoxDbAndBadge } from "../../firefox/browser";
import {
    REALTIME_MODULE_WORKER_EXPECTED_BYTES,
    REALTIME_SENT_BYTES,
    REALTIME_WS_EXPECTED_BYTES,
} from "../../fixtures";
import { expect, test } from "../helpers/firefoxFixtures";

test("realtime-ws-and-worker", async ({ firefoxSession, mainPage, fixtureTarget, resetUsage }) => {
    await resetUsage();
    const target = fixtureTarget("fixture:realtime-call");
    const origin = new URL(target.url).origin;
    await mainPage.goto(target.url, { waitUntil: "domcontentloaded" });

    await mainPage.locator("#btn-ws").click();
    await expect(mainPage.locator("#ws-status")).toContainText(
        `WebSocket ${REALTIME_WS_EXPECTED_BYTES} done`,
    );

    await mainPage.locator("#btn-module-worker").click();
    await expect(mainPage.locator("#worker-status")).toContainText(
        `Module worker ${REALTIME_MODULE_WORKER_EXPECTED_BYTES} done`,
    );

    const expectedTotal = REALTIME_WS_EXPECTED_BYTES + REALTIME_MODULE_WORKER_EXPECTED_BYTES;
    await expect
        .poll(async () => (await readFirefoxDbAndBadge(firefoxSession)).todayUsage[origin], {
            timeout: 8_000,
            message: `todayUsage[${origin}] === ${expectedTotal} after WS + module worker`,
        })
        .toBe(expectedTotal);
    expect((await readFirefoxDbAndBadge(firefoxSession)).todayUploads[origin]).toBe(
        REALTIME_SENT_BYTES,
    );
});
