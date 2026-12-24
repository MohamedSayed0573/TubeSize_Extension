import { readPageSummary, resolveTargetUrl, waitForSettle } from "../../browser";
import { expect, test } from "../helpers/chromiumFixtures";

test("settings-and-rtl", async ({ mainPage, serviceWorker, extId, navigateMainPage }) => {
    try {
        await navigateMainPage(resolveTargetUrl(extId, "settings"));

        const downloadTrackingSwitch = mainPage.getByRole("switch", {
            name: "Track browser file downloads",
        });
        await expect(downloadTrackingSwitch).toBeVisible();
        await expect(downloadTrackingSwitch).toHaveAttribute("aria-checked", "false");

        const advancedSwitch = mainPage.getByRole("switch", {
            name: "Advanced view",
        });
        await expect(advancedSwitch).toBeVisible();
        await advancedSwitch.click();
        await expect(advancedSwitch).toHaveAttribute("aria-checked", "true");

        await mainPage.getByRole("combobox", { name: "Language" }).click();
        await mainPage.getByRole("option", { name: "العربية" }).click();
        await expect(mainPage.locator("html")).toHaveAttribute("dir", "rtl");
        await expect(mainPage.locator("html")).toHaveAttribute("lang", "ar");

        await mainPage.reload({ waitUntil: "domcontentloaded" });
        const settled = await waitForSettle(mainPage, 6_000);
        expect(settled, "Settings page did not settle after reload.").toBe(true);
        const summary = await readPageSummary(mainPage);
        expect(
            summary.hasErrorBoundary,
            "Settings page rendered an error boundary after reload.",
        ).toBe(false);

        await expect(mainPage.locator("html")).toHaveAttribute("dir", "rtl");
        await expect(mainPage.locator("html")).toHaveAttribute("lang", "ar");

        const arabicDownloadTrackingSwitch = mainPage.getByRole("switch", {
            name: "تتبّع تنزيلات ملفات المتصفح",
        });
        await expect(arabicDownloadTrackingSwitch).toBeVisible();
        await expect(arabicDownloadTrackingSwitch).toHaveAttribute("aria-checked", "false");

        const sync = await serviceWorker.evaluate(
            async () =>
                (await chrome.storage.sync.get(null)) as {
                    advancedView?: unknown;
                    language?: unknown;
                },
        );
        expect(sync).toMatchObject({ advancedView: true, language: "ar" });
    } finally {
        await serviceWorker.evaluate(async () => {
            await chrome.storage.sync.set({
                language: "en",
                advancedView: false,
            });
        });
    }
});
