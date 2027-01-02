import { setTimeout as delay } from "node:timers/promises";

import {
    REALTIME_MODULE_WORKER_EXPECTED_BYTES,
    REALTIME_SENT_BYTES,
    REALTIME_WS_EXPECTED_BYTES,
} from "../../fixtures";
import { inspectDb } from "../../seed";
import { expect, test } from "../helpers/chromiumFixtures";
import { USAGE_FLUSH_SETTLE_MS } from "../helpers/sharedFixtures";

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
    await navigateMainPage(target);

    await mainPage.locator("#btn-ws").click();
    await expect(mainPage.locator("#ws-status")).toContainText(
        `WebSocket ${REALTIME_WS_EXPECTED_BYTES} done`,
    );
    await expect
        .poll(async () => (await inspectDb(serviceWorker)).todayUsage[origin], {
            timeout: 8_000,
            message: `todayUsage[${origin}] === ${REALTIME_WS_EXPECTED_BYTES} after WebSocket`,
        })
        .toBe(REALTIME_WS_EXPECTED_BYTES);

    const expectedAfterWorker = REALTIME_WS_EXPECTED_BYTES + REALTIME_MODULE_WORKER_EXPECTED_BYTES;
    await mainPage.locator("#btn-module-worker").click();
    await expect(mainPage.locator("#worker-status")).toContainText(
        `Module worker ${REALTIME_MODULE_WORKER_EXPECTED_BYTES} done`,
    );
    await expect
        .poll(async () => (await inspectDb(serviceWorker)).todayUsage[origin], {
            timeout: 8_000,
            message: `todayUsage[${origin}] === ${expectedAfterWorker} after module worker`,
        })
        .toBe(expectedAfterWorker);
    expect((await inspectDb(serviceWorker)).todayUploads[origin]).toBe(REALTIME_SENT_BYTES);

    await mainPage.locator("#btn-webrtc").click();
    await expect(mainPage.locator("#webrtc-status")).toContainText("WebRTC call done:", {
        timeout: 15_000,
    });
    const expectedRtcBytes = Number(
        await mainPage.locator("#webrtc-status").getAttribute("data-rtc-bytes"),
    );
    expect(expectedRtcBytes).toBeGreaterThanOrEqual(150_000);

    const minRtcBytes = Math.floor(expectedRtcBytes * 0.85);
    const maxRtcBytes = Math.ceil(expectedRtcBytes * 1.25);
    await expect
        .poll(async () => (await inspectDb(serviceWorker)).todayUsage[origin] ?? 0, {
            timeout: 10_000,
            message: `todayUsage[${origin}] >= ${expectedAfterWorker + minRtcBytes} after WebRTC`,
        })
        .toBeGreaterThanOrEqual(expectedAfterWorker + minRtcBytes);

    await delay(USAGE_FLUSH_SETTLE_MS);
    const dbAfter = await inspectDb(serviceWorker);
    const rtcDelta = (dbAfter.todayUsage[origin] ?? 0) - expectedAfterWorker;
    expect(rtcDelta).toBeGreaterThanOrEqual(minRtcBytes);
    expect(rtcDelta).toBeLessThanOrEqual(maxRtcBytes);
    // Both ends of the call are on this page, so every byte one end sends the other receives.
    const rtcSent = (dbAfter.todayUploads[origin] ?? 0) - REALTIME_SENT_BYTES;
    expect(rtcSent / rtcDelta).toBeGreaterThan(0.4);
    expect(rtcSent / rtcDelta).toBeLessThan(0.6);

    await expect
        .poll(async () => (await getBadgeText()).length, {
            timeout: 4_000,
            message: "non-empty toolbar badge text after realtime-call",
        })
        .toBeGreaterThan(0);
});
