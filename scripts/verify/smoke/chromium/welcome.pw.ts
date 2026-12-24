import { resolveTargetUrl } from "../../browser";
import { expect, test } from "../helpers/chromiumFixtures";

test("welcome", async ({ mainPage, extId, navigateMainPage }) => {
    await navigateMainPage(resolveTargetUrl(extId, "welcome.html"));
    await expect(
        mainPage.getByRole("heading", { name: "Pin TubeSize to your toolbar" }),
    ).toBeVisible();

    await mainPage.getByRole("button", { name: "Skip for now" }).click();
    await expect(mainPage.getByRole("heading", { name: "You're all set" })).toBeVisible();
});
