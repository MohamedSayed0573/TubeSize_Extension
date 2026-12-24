import { expect, test } from "../helpers/chromiumFixtures";

interface QualityMenuAudit {
    badges: Record<string, string | null>;
    premiumHasBadge: boolean;
    autoHasBadge: boolean;
}

test("youtube-vod", async ({
    mainPage,
    serviceWorker,
    fixtureTarget,
    navigateMainPage,
    withToolbarPopup,
    assertPopupSettles,
}) => {
    await serviceWorker.evaluate(async () => {
        await chrome.storage.sync.set({
            toasterEnabled: true,
            toasterThreshold: 500,
        });
    });
    await navigateMainPage(fixtureTarget("fixture:youtube-vod"));

    await mainPage.getByRole("button", { name: "Set video 2160p" }).click();
    const toastHost = mainPage.locator("#TubeSize-Toast-Host");
    await expect(toastHost).toBeVisible();
    await expect(toastHost.locator(".container")).toContainText(/\b2160p\b/);
    await expect(toastHost.locator(".container")).toContainText(/\b500\b/);

    await toastHost.getByRole("button", { name: "OK", exact: true }).click();
    await expect(toastHost).toBeHidden();

    await mainPage.getByRole("button", { name: "Open Quality Menu" }).click();
    await expect(
        mainPage.locator(".ytp-quality-menu .tubesize-quality-menu-panel").first(),
    ).toBeVisible();

    const menuAudit = await mainPage.evaluate((): QualityMenuAudit => {
        const badges: Record<string, string | null> = {};
        let premiumHasBadge = false;
        let autoHasBadge = false;

        for (const label of document.querySelectorAll(".ytp-quality-menu .ytp-menuitem-label")) {
            const span = label.querySelector("div > span");
            const badge = label.querySelector(".tubesize-quality-menu-panel");
            const badgeText = badge?.textContent?.trim() ?? null;
            if (!span) continue;

            if (span.querySelector(".ytp-premium-label")) {
                premiumHasBadge = badge !== null;
                continue;
            }

            const text = span.textContent?.trim() ?? "";
            if (text === "Auto") {
                autoHasBadge = badge !== null;
                continue;
            }

            badges[text] = badgeText;
        }

        return { badges, premiumHasBadge, autoHasBadge };
    });

    for (const resolution of ["2160p", "1080p", "720p"]) {
        expect(menuAudit.badges[resolution]).toMatch(/\b(?:KB|MB|GB)\b/);
    }
    expect(menuAudit.premiumHasBadge).toBe(false);
    expect(menuAudit.autoHasBadge).toBe(false);

    await withToolbarPopup(async (popupPage) => {
        await assertPopupSettles({
            popupPage,
            requiredPatterns: [
                { label: "1080p resolution", pattern: /\b1080p\b/ },
                { label: "SI size unit (MB/GB)", pattern: /\b(?:MB|GB)\b/ },
            ],
        });
    });
});
