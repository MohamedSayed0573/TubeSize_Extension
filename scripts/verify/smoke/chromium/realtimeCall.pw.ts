import { setTimeout as delay } from "node:timers/promises";

import { REALTIME_MODULE_WORKER_EXPECTED_BYTES, REALTIME_WS_EXPECTED_BYTES } from "../../fixtures";
import { inspectDb, readTraffic } from "../../seed";
import { expect, test } from "../helpers/chromiumFixtures";
import {
    expectPageCounted,
    REALTIME_WS_AND_WORKER_TRAFFIC,
    REALTIME_WS_TRAFFIC,
    USAGE_FLUSH_SETTLE_MS,
} from "../helpers/sharedFixtures";

test("realtime-call", async ({
    mainPage,
    serviceWorker,
    fixtureTarget,
    navigateMainPage,
    getBadgeText,
    resetUsage,
}) => {
    await resetUsage("empty");

    const target = fixtureTarget("fixture:realtime-call");
    const origin = new URL(target.url).origin;
    let pageBytes = 0;
    const readToday = async () => {
        const { downloaded, uploaded } = readTraffic(await inspectDb(serviceWorker), origin);
        return { downloaded: downloaded - pageBytes, uploaded };
    };
    await navigateMainPage(target);
    pageBytes = await expectPageCounted(mainPage, readToday);

    await mainPage.locator("#btn-ws").click();
    await expect(mainPage.locator("#ws-status")).toContainText(
        `WebSocket ${REALTIME_WS_EXPECTED_BYTES} done`,
    );
    await expect
        .poll(readToday, { timeout: 8_000, message: `usage of ${origin} after WebSocket` })
        .toEqual(REALTIME_WS_TRAFFIC);

    await mainPage.locator("#btn-module-worker").click();
    await expect(mainPage.locator("#worker-status")).toContainText(
        `Module worker ${REALTIME_MODULE_WORKER_EXPECTED_BYTES} done`,
    );
    await expect
        .poll(readToday, { timeout: 8_000, message: `usage of ${origin} after module worker` })
        .toEqual(REALTIME_WS_AND_WORKER_TRAFFIC);

    await mainPage.locator("#btn-webrtc").click();
    await expect(mainPage.locator("#webrtc-status")).toContainText("WebRTC call done:", {
        timeout: 15_000,
    });
    const expectedRtcBytes = Number(
        await mainPage.locator("#webrtc-status").getAttribute("data-rtc-bytes"),
    );
    expect(expectedRtcBytes).toBeGreaterThanOrEqual(150_000);

    // Both ends of the call are on this page, so each direction carries half of the bytes. That also
    // means swapped directions look the same here; the unit tests and `live usage-webrtc` catch those.
    const minBytesEachWay = Math.floor((expectedRtcBytes / 2) * 0.85);
    const maxBytesEachWay = Math.ceil((expectedRtcBytes / 2) * 1.25);
    const readRtcTraffic = async () => {
        const { downloaded, uploaded } = await readToday();
        return {
            downloaded: downloaded - REALTIME_WS_AND_WORKER_TRAFFIC.downloaded,
            uploaded: uploaded - REALTIME_WS_AND_WORKER_TRAFFIC.uploaded,
        };
    };
    await expect
        .poll(
            async () => {
                const { downloaded, uploaded } = await readRtcTraffic();
                return Math.min(downloaded, uploaded);
            },
            {
                timeout: 10_000,
                message: `at least ${minBytesEachWay} WebRTC bytes counted in each direction`,
            },
        )
        .toBeGreaterThanOrEqual(minBytesEachWay);

    await delay(USAGE_FLUSH_SETTLE_MS);
    const rtcTraffic = await readRtcTraffic();
    expect(rtcTraffic.downloaded).toBeLessThanOrEqual(maxBytesEachWay);
    expect(rtcTraffic.uploaded).toBeLessThanOrEqual(maxBytesEachWay);

    await expect
        .poll(async () => (await getBadgeText()).length, {
            timeout: 4_000,
            message: "non-empty toolbar badge text after realtime-call",
        })
        .toBeGreaterThan(0);
});
