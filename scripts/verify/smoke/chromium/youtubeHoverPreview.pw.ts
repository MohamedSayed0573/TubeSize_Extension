import { setTimeout as delay } from "node:timers/promises";

import { clearMediaCacheKeys, readMediaCacheKeys } from "../../browser";
import { expect, test } from "../helpers/chromiumFixtures";

test("youtube-hover-preview", async ({
    mainPage,
    serviceWorker,
    fixtureTarget,
    navigateMainPage,
}) => {
    await clearMediaCacheKeys(serviceWorker);
    await serviceWorker.evaluate(async () => {
        await chrome.storage.sync.set({
            language: "en",
            hoverPreviewEnabled: true,
        });
    });

    try {
        await navigateMainPage(fixtureTarget("fixture:youtube-home"));

        const hoverHost = mainPage.locator("#TubeSize-Hover-Host");
        const vodThumb = mainPage.locator('[data-testid="card-vod-legacy"] #thumbnail');
        const vodTitle = mainPage.locator('[data-testid="card-vod-legacy"] #video-title-link');
        const liveThumb = mainPage.locator(
            '[data-testid="card-live-lockup"] .yt-lockup-view-model__content-image',
        );
        const membersThumb = mainPage.locator('[data-testid="card-members-only"] #thumbnail');
        const shortsThumb = mainPage.locator('[data-testid="card-shorts"] #thumbnail');
        const mixThumb = mainPage.locator('[data-testid="card-mix"] #thumbnail');
        const topFlipThumb = mainPage.locator('[data-testid="card-top-flip"] #thumbnail');
        const sidebarThumb = mainPage.locator('[data-testid="card-narrow-sidebar"] #thumbnail');

        await vodThumb.hover();
        await delay(250);
        await mainPage.mouse.move(10, 10);
        await delay(650);
        await expect(hoverHost).toHaveCount(0);
        expect(await readMediaCacheKeys(serviceWorker)).not.toContain("youtube:I82j7AzMU80");

        await vodThumb.hover();
        await expect(hoverHost.locator(".tier").first()).toBeVisible();
        await expect(hoverHost.locator(".strip")).toHaveAttribute("data-placement", "above");
        await expect(hoverHost.locator(".tier-label")).toHaveText([
            "1080p",
            "720p",
            "480p",
            "360p",
        ]);

        await mainPage.evaluate(() => {
            const mount: unknown = Reflect.get(window, "__tsMountVideoPreview");
            if (typeof mount === "function") {
                mount('[data-testid="card-vod-legacy"] #thumbnail');
            }
        });
        const vodBox = await vodThumb.boundingBox();
        expect(vodBox).not.toBeNull();
        await mainPage.mouse.move(vodBox!.x + vodBox!.width / 2, vodBox!.y + vodBox!.height / 2);
        await delay(120);
        await expect(hoverHost).toHaveCount(1);
        await mainPage.evaluate(() => {
            const unmount: unknown = Reflect.get(window, "__tsUnmountVideoPreview");
            if (typeof unmount === "function") {
                unmount();
            }
        });

        await mainPage.keyboard.press("Escape");
        await expect(hoverHost).toHaveCount(0);

        await vodTitle.hover();
        await expect(hoverHost.locator(".tier").first()).toBeVisible();
        await mainPage.mouse.move(10, 10);
        await expect(hoverHost).toHaveCount(0);

        await liveThumb.hover();
        await expect(hoverHost.locator(".live-dot")).toBeVisible();
        await expect(hoverHost.locator(".strip")).toContainText(/\/hour\b/);
        await mainPage.mouse.move(10, 10);
        await expect(hoverHost).toHaveCount(0);

        await membersThumb.hover();
        await expect(hoverHost.locator(".note")).toContainText(/Members-only/i);
        await mainPage.mouse.move(10, 10);
        await expect(hoverHost).toHaveCount(0);

        await shortsThumb.hover();
        await delay(950);
        await expect(hoverHost).toHaveCount(0);

        await mixThumb.hover();
        await delay(950);
        await expect(hoverHost).toHaveCount(0);

        await topFlipThumb.hover();
        await expect(hoverHost.locator(".tier").first()).toBeVisible();
        await expect(hoverHost.locator(".strip")).toHaveAttribute("data-placement", "below");

        await sidebarThumb.hover();
        await expect(hoverHost.locator(".tier").first()).toBeVisible();
        const clampedOk = await mainPage.evaluate(() => {
            const host = document.querySelector<HTMLElement>("#TubeSize-Hover-Host");
            const rect = host?.shadowRoot?.querySelector(".strip")?.getBoundingClientRect();
            return rect
                ? rect.left >= 8 && rect.right <= document.documentElement.clientWidth - 7
                : false;
        });
        expect(clampedOk, "Narrow sidebar hover strip overflowed viewport bounds.").toBe(true);

        await mainPage.mouse.move(10, 10);
        await expect(hoverHost).toHaveCount(0);
        await serviceWorker.evaluate(async () => {
            await chrome.storage.sync.set({ hoverPreviewEnabled: false });
        });
        await sidebarThumb.hover();
        await delay(950);
        await expect(hoverHost).toHaveCount(0);
    } finally {
        await serviceWorker.evaluate(async () => {
            await chrome.storage.sync.set({ hoverPreviewEnabled: true });
        });
    }
});
