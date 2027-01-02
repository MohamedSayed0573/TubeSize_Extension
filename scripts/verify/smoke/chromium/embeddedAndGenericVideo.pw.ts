import { inspectDb, readTraffic } from "../../seed";
import { expect, test } from "../helpers/chromiumFixtures";

test("embedded-and-generic-video", async ({
    mainPage,
    serviceWorker,
    fixtureTarget,
    navigateMainPage,
    withToolbarPopup,
    assertPopupSettles,
}) => {
    await navigateMainPage(fixtureTarget("fixture:embed-youtube"));
    await expect(mainPage.locator("#embed-status")).toContainText("Embed ready");

    await withToolbarPopup(async (popupPage) => {
        await assertPopupSettles({
            popupPage,
            requiredPatterns: [
                { label: "embedded YouTube title", pattern: /How does Claude Code/ },
                { label: "1080p Current badge", pattern: /1080p[\s\S]*Current/ },
                { label: "100.92 MB estimate", pattern: /100\.92 MB/ },
            ],
        });
    });

    await mainPage.getByRole("button", { name: "Trigger embed traffic 100 KB" }).click();
    await expect(mainPage.locator("#embed-status")).toContainText("Embed traffic 100000 done");
    await expect
        .poll(
            async () => {
                const db = await inspectDb(serviceWorker);
                return (
                    readTraffic(db, "https://video-blog.mock.invalid").downloaded >= 100_000 &&
                    (db.todayWatchHistory["youtube:I82j7AzMU80"] ?? 0) >= 100_000
                );
            },
            {
                timeout: 8_000,
                message:
                    "embedded YouTube traffic attributed to video-blog.mock.invalid siteUsage and youtube:I82j7AzMU80 watchHistory",
            },
        )
        .toBe(true);

    await navigateMainPage(fixtureTarget("fixture:generic-hls"));
    await expect(mainPage.locator("#hls-status")).toContainText("HLS manifests loaded");
    await withToolbarPopup(async (popupPage) => {
        await assertPopupSettles({
            popupPage,
            requiredPatterns: [
                { label: "HLS title", pattern: /Generic HLS Stream Demo/ },
                { label: "1080p 300 MB", pattern: /1080p[\s\S]*300 MB/ },
                { label: "720p 180 MB", pattern: /720p[\s\S]*180 MB/ },
                { label: "480p 60 MB", pattern: /480p[\s\S]*60 MB/ },
            ],
        });
    });

    await navigateMainPage(fixtureTarget("fixture:generic-dash"));
    await expect(mainPage.locator("#dash-status")).toContainText("DASH manifest loaded");
    await withToolbarPopup(async (popupPage) => {
        await assertPopupSettles({
            popupPage,
            requiredPatterns: [
                { label: "DASH title", pattern: /Generic DASH Shadow Player/ },
                {
                    label: "1080p 312 MB (video + audio)",
                    pattern: /1080p[\s\S]*312 MB/,
                },
                { label: "720p 162 MB (video + audio)", pattern: /720p[\s\S]*162 MB/ },
            ],
        });
    });

    await navigateMainPage(fixtureTarget("fixture:generic-direct"));
    await withToolbarPopup(async (popupPage) => {
        await assertPopupSettles({
            popupPage,
            requireResolutionLabel: false,
            requiredPatterns: [
                { label: "direct video title", pattern: /Direct MP4 Demo/ },
                { label: "fallback Video label", pattern: /\bVideo\b/ },
                { label: "45 MB probed size", pattern: /45 MB/ },
            ],
        });
    });

    await navigateMainPage(fixtureTarget("fixture:multi-video"));
    await withToolbarPopup(async (popupPage) => {
        await assertPopupSettles({
            popupPage,
            requireResolutionLabel: false,
            requiredPatterns: [
                { label: "first clip title", pattern: /First Clip/ },
                { label: "25 MB probed size", pattern: /25 MB/ },
                { label: "switcher counter 1 / 2", pattern: /1 \/ 2/ },
            ],
        });
        await popupPage.getByRole("button", { name: "Next video" }).click();
        await assertPopupSettles({
            popupPage,
            requireResolutionLabel: false,
            requiredPatterns: [
                { label: "second clip title", pattern: /Second Clip/ },
                { label: "60 MB probed size", pattern: /60 MB/ },
                { label: "switcher counter 2 / 2", pattern: /2 \/ 2/ },
            ],
        });
    });

    await mainPage.getByRole("button", { name: "Play Second Clip" }).click();
    await expect(mainPage.locator("#multi-status")).toContainText("Second Clip playing");
    await withToolbarPopup(async (popupPage) => {
        await assertPopupSettles({
            popupPage,
            requireResolutionLabel: false,
            requiredPatterns: [
                {
                    label: "first clip still first in page order",
                    pattern: /First Clip/,
                },
                { label: "page order counter 1 / 2", pattern: /1 \/ 2/ },
            ],
        });
        await popupPage.getByRole("button", { name: "Next video" }).click();
        await assertPopupSettles({
            popupPage,
            requiredPatterns: [
                { label: "playing clip title", pattern: /Second Clip/ },
                { label: "720p Current badge", pattern: /720p[\s\S]*Current/ },
                { label: "60 MB probed size", pattern: /60 MB/ },
                { label: "page order counter 2 / 2", pattern: /2 \/ 2/ },
            ],
        });
    });
});
