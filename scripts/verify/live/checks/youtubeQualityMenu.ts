import type { Page } from "@playwright/test";

import { loadPlaywright } from "../../playwright";
import { assertRowsMatchYoutubePlayer, parsePopupFormatRows } from "../helpers/popup";
import {
    BLOCK_YOUTUBE_VIDEO_ARGS,
    YOUTUBE_VOD_URL,
    type YoutubePlayerGroundTruth,
} from "../helpers/youtube";
import { requireTruth, runParts, UI_TIMEOUT_MS, VIDEO_LINK, videoIdOf } from "../helpers/youtubeUi";
import { InconclusiveError, type LiveCheck } from "../types";

/** One row of YouTube's own quality menu and the size TubeSize added to it. */
interface QualityMenuRow {
    label: string;
    badge: string;
}

const TIER_LABEL_RE = /^\s*(\d{3,4})p/;

/** Returns how many tiers carry the right size. */
export function assertQualityMenu(
    menu: readonly QualityMenuRow[],
    truth: YoutubePlayerGroundTruth,
): number {
    const tiers = menu.flatMap(({ label, badge }) => {
        const height = Number(TIER_LABEL_RE.exec(label)?.[1] ?? 0);
        return height > 0 && !/premium/i.test(label) ? [{ height, badge }] : [];
    });
    const heights = new Set(tiers.map((tier) => tier.height));
    if (!tiers.some((tier) => tier.badge)) {
        throw new Error(
            `YouTube's quality menu opened with ${[...heights].map((h) => `${h}p`).join(", ") || "no qualities"}, but TubeSize added no sizes to it (selectors: src/entrypoints/content/qualityMenuInjector.ts)`,
        );
    }
    const rows = tiers.flatMap(({ height, badge }) => parsePopupFormatRows(`${height}p ${badge}`));
    // The player may offer fewer tiers than the page lists.
    const offered = [...truth.videoBytesByHeight].filter(([height]) => heights.has(height));
    return assertRowsMatchYoutubePlayer(rows, { ...truth, videoBytesByHeight: new Map(offered) })
        .verifiedCount;
}

async function openQualityMenu(page: Page): Promise<void> {
    const player = page.locator("#movie_player");
    const settings = player.getByRole("button", { name: "Settings" }).first();
    try {
        await player.hover({ timeout: UI_TIMEOUT_MS });
        // YouTube keeps the menu open across videos, and a click would then close it.
        const isOpen = await settings.getAttribute("aria-expanded", { timeout: UI_TIMEOUT_MS });
        if (isOpen === "true") await settings.click({ timeout: UI_TIMEOUT_MS });
        await settings.click({ timeout: UI_TIMEOUT_MS });
        await player
            .getByRole("menuitem")
            .filter({ hasText: "Quality" })
            .click({ timeout: UI_TIMEOUT_MS });
    } catch (err) {
        if (await page.locator("#movie_player.ad-showing").count()) {
            throw new InconclusiveError("An ad is hiding YouTube's quality menu");
        }
        throw new Error(
            `Could not open YouTube's quality menu: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`,
            { cause: err },
        );
    }
}

async function readQualityMenu(page: Page): Promise<QualityMenuRow[]> {
    return await page.locator('#movie_player [role="menuitemradio"]').evaluateAll((rows) =>
        rows.map((row) => {
            const badge =
                row.querySelector(".tubesize-quality-menu-panel")?.textContent?.trim() ?? "";
            return { label: (row.textContent ?? "").replace(badge, "").trim(), badge };
        }),
    );
}

async function checkQualityMenu(page: Page, timeoutMs: number): Promise<void> {
    const { expect } = loadPlaywright();
    const truth = await requireTruth(page, timeoutMs);
    await openQualityMenu(page);
    // Sizes arrive once the background has parsed the page, so keep looking.
    let lastError: unknown;
    await expect
        .poll(
            async () => {
                try {
                    assertQualityMenu(await readQualityMenu(page), truth);
                    return true;
                } catch (err) {
                    lastError = err;
                    return false;
                }
            },
            { timeout: UI_TIMEOUT_MS },
        )
        .toBe(true)
        .catch(() => {
            throw lastError;
        });
}

/**
 * Moves to another video by the same channel using YouTube's own links, which
 * keeps the page alive. Suggested videos would do too, but they often open with
 * an ad, and an ad hides the quality menu.
 */
async function openNextChannelVideo(page: Page): Promise<void> {
    const { expect } = loadPlaywright();
    const before = videoIdOf(page.url());
    try {
        await page
            .locator('#primary a[href^="/@"]:visible')
            .first()
            .click({ timeout: UI_TIMEOUT_MS });
        // The address changes before the page does, so wait for the old suggestions
        // to go, or the next click lands on one of them.
        await expect(page.locator(`#secondary ${VIDEO_LINK}:visible`)).toHaveCount(0, {
            timeout: UI_TIMEOUT_MS,
        });
        await page
            .locator(`${VIDEO_LINK}:not([href*="${before}"]):visible`)
            // A length such as 12:34 rules out live streams and premieres.
            .filter({ has: page.locator("img"), hasText: /\d:\d\d/ })
            .first()
            .click({ timeout: UI_TIMEOUT_MS });
        await page.waitForURL(/\/watch\?/, { timeout: UI_TIMEOUT_MS, waitUntil: "commit" });
    } catch (err) {
        throw new InconclusiveError(
            `Could not click through to another video: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`,
        );
    }
}

export const youtubeQualityMenu: LiveCheck = {
    name: "youtube-quality-menu",
    url: YOUTUBE_VOD_URL,
    extraArgs: BLOCK_YOUTUBE_VIDEO_ARGS,
    async run({ page, navigate, timeoutMs }) {
        await navigate(YOUTUBE_VOD_URL);
        const passed = await runParts([
            { name: "opened video", run: () => checkQualityMenu(page, timeoutMs) },
            {
                name: "next video without a reload",
                async run() {
                    await page.keyboard.press("Escape");
                    await openNextChannelVideo(page);
                    await checkQualityMenu(page, timeoutMs);
                },
            },
        ]);
        return { detail: `Every quality in YouTube's menu has the right size (${passed})` };
    },
};
