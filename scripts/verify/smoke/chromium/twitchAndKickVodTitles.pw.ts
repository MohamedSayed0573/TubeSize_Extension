import { clearMediaCacheKeys } from "../../browser";
import { expect, test } from "../helpers/chromiumFixtures";

test("twitch-and-kick-vod-titles", async ({
    serviceWorker,
    fixtureTarget,
    navigateMainPage,
    withToolbarPopup,
}) => {
    await clearMediaCacheKeys(serviceWorker);
    await navigateMainPage(fixtureTarget("fixture:twitch-vod"));
    await withToolbarPopup(async (popupPage) => {
        const root = popupPage.locator("#root");
        await expect(root).toContainText("Ranked grind to Radiant");
        await expect(root).not.toContainText("Twitch Video");
    });

    await clearMediaCacheKeys(serviceWorker);
    await navigateMainPage(fixtureTarget("fixture:kick-vod"));
    await withToolbarPopup(async (popupPage) => {
        await expect(popupPage.locator("#root")).toContainText("Late night variety");
    });
});
