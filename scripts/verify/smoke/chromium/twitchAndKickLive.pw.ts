import { expect, test } from "../helpers/chromiumFixtures";

test("twitch-and-kick-live", async ({
    mainPage,
    fixtureTarget,
    navigateMainPage,
    withToolbarPopup,
    assertPopupSettles,
}) => {
    const expectedResolutions = ["1080p", "720p", "480p"] as const;
    const assertLivePopupRates = async (
        platform: string,
        popupPage: Parameters<Parameters<typeof withToolbarPopup>[0]>[0],
    ) => {
        await assertPopupSettles({
            popupPage,
            requiredPatterns: [
                { label: "hourly SI rate", pattern: /\b(?:KB|MB|GB)\/hour\b/ },
                { label: "per-minute SI rate", pattern: /\b(?:KB|MB|GB)\/min\b/ },
            ],
        });

        const rows = (await popupPage.locator('#root div[dir="ltr"]').allInnerTexts()).map((text) =>
            text.replaceAll(/\s+/g, " ").trim(),
        );

        for (const res of expectedResolutions) {
            const rowPattern = new RegExp(`\\b${res}\\b`);
            const row = rows.find((text) => rowPattern.test(text));
            expect(row, `${platform} live popup missing ${res} format row`).toBeDefined();
            expect(row).toMatch(/\b(?:KB|MB|GB)\/hour\b/);
            expect(row).toMatch(/\b(?:KB|MB|GB)\/min\b/);
        }
    };

    const assertQualityMenuBadges = async (platform: string) => {
        await mainPage.getByRole("button", { name: "Open Quality Menu" }).click();
        const menu = mainPage.getByRole("menu", { name: "Quality" });
        for (const res of expectedResolutions) {
            await expect(
                menu.getByRole("menuitemradio", { name: new RegExp(`^${res}`) }),
                `${platform} quality menu missing ${res} hourly badge`,
            ).toContainText(/\b(?:KB|MB|GB)\/hour/);
        }
        for (const untouched of ["Auto", "160p"]) {
            await expect(
                menu.getByRole("menuitemradio", { name: untouched, exact: true }),
            ).not.toContainText("/hour");
        }
    };

    await navigateMainPage(fixtureTarget("fixture:twitch-live"));
    await assertQualityMenuBadges("Twitch");
    await withToolbarPopup(async (popupPage) => {
        await assertLivePopupRates("Twitch", popupPage);
    });

    await navigateMainPage(fixtureTarget("fixture:kick-live"));
    await assertQualityMenuBadges("Kick");
    await withToolbarPopup(async (popupPage) => {
        await assertLivePopupRates("Kick", popupPage);
    });
});
