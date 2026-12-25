import { inspectDb } from "../../seed";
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
                    (db.todayUsage["https://video-blog.mock.invalid"] ?? 0) >= 100_000 &&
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
            requiredPatterns: [
                { label: "playing clip first", pattern: /Second Clip/ },
                { label: "720p Current badge", pattern: /720p[\s\S]*Current/ },
                { label: "60 MB probed size", pattern: /60 MB/ },
                { label: "playing-first counter 1 / 2", pattern: /1 \/ 2/ },
            ],
        });
        await popupPage.getByRole("button", { name: "Next video" }).click();
        await assertPopupSettles({
            popupPage,
            requireResolutionLabel: false,
            requiredPatterns: [
                { label: "idle first clip second", pattern: /First Clip/ },
                { label: "25 MB probed size", pattern: /25 MB/ },
                { label: "playing-first counter 2 / 2", pattern: /2 \/ 2/ },
            ],
        });
    });

    await navigateMainPage(fixtureTarget("fixture:generic-progressive-mse"));
    await expect(mainPage.locator("#mse-status")).toContainText("Progressive MSE tracks loaded");
    await withToolbarPopup(async (popupPage) => {
        await assertPopupSettles({
            popupPage,
            requireResolutionLabel: false,
            requiredPatterns: [
                { label: "progressive MSE title", pattern: /Progressive MSE Reel/ },
                { label: "combined 32 MB size (28 MB video + 4 MB audio)", pattern: /32 MB/ },
            ],
        });
        await expect(popupPage.getByRole("navigation", { name: "Detected videos" })).toHaveCount(0);
    });

    await mainPage.evaluate(() => window.scrollTo(0, 1100));
    await withToolbarPopup(async (popupPage) => {
        await expect(popupPage.locator("[data-popup-state='offscreen-video']")).toBeVisible();
        await expect(popupPage.getByText("Scroll to a video")).toBeVisible();
    });

    await mainPage.evaluate(async () => {
        document.body.replaceChildren();
        window.scrollTo(0, 0);
        const video = document.createElement("video");
        video.style.width = "480px";
        video.style.height = "270px";
        document.body.append(video);
        const access = await navigator.requestMediaKeySystemAccess("org.w3.clearkey", [
            {
                initDataTypes: ["cenc"],
                videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }],
            },
        ]);
        const keys = await access.createMediaKeys();
        await video.setMediaKeys(keys);
    });
    await withToolbarPopup(async (popupPage) => {
        await expect(popupPage.locator("[data-popup-state='protected-video']")).toBeVisible();
        await expect(popupPage.getByText("DRM-protected video")).toBeVisible();
    });
});
