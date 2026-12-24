import { expect, test } from "../helpers/firefoxFixtures";

test("youtube-vod-content", async ({ mainPage, fixtureTarget }) => {
    const target = fixtureTarget("fixture:youtube-vod");
    await mainPage.goto(target.url, { waitUntil: "load" });
    await mainPage.waitForFunction(
        () => (document.querySelector("video")?.videoHeight ?? 0) > 0,
        undefined,
        { timeout: 10_000 },
    );
    await mainPage.getByRole("button", { name: "Set video 2160p" }).click();

    const toastHost = mainPage.locator("#TubeSize-Toast-Host");
    await expect(toastHost).toBeVisible();
    await expect(toastHost.locator(".container")).toContainText(/\b2160p\b/);
    await expect(toastHost.locator(".container")).toContainText(/\b600\b/);
    await toastHost.getByRole("button", { name: "OK", exact: true }).click();
    await expect(toastHost).toBeHidden();

    await mainPage.getByRole("button", { name: "Open Quality Menu" }).click();
    const badges = mainPage.locator(".ytp-quality-menu .tubesize-quality-menu-panel");
    await expect(badges.first()).toBeVisible();
    expect(await badges.allTextContents()).toEqual(
        expect.arrayContaining([expect.stringContaining("100.92 MB")]),
    );
});
