import { expect, type Locator, type Page, type Worker } from "@playwright/test";

import { readMediaCacheKeys } from "../../browser/launch";
import type { YoutubePlayerGroundTruth } from "../estimation/groundTruth";
import { parsePopupFormatRows } from "../estimation/popup";
import { InconclusiveError, type LiveCheck, type LiveCheckContext } from "../types";
import {
    BLOCK_YOUTUBE_VIDEO_ARGS,
    hasPlayableFormats,
    readYoutubeTruth,
    YOUTUBE_VOD_URL,
} from "../youtubePage";
import { assertPlaylistTotals, assertQualityMenu, type QualityMenuRow, runParts } from "./judge";

// These find YouTube's elements by role, link, and text, never by the class
// names TubeSize uses, so a renamed class breaks TubeSize and not the check.

const UI_TIMEOUT_MS = 10_000;
const PLAYLIST_TIMEOUT_MS = 45_000;
const HOVER_CANDIDATES = 3;
const YOUTUBE_CHANNEL_URL = "https://www.youtube.com/@BlenderOfficial/videos";
const YOUTUBE_SEARCH_URL = "https://www.youtube.com/results?search_query=blender+open+movie";
const YOUTUBE_PLAYLIST_ID = "PLa1F2ddGya_8Geu0rJ4y4dVCc9jZxS2IB"; // Blender HQ, 3 videos
const YOUTUBE_PLAYLIST_URL = `https://www.youtube.com/playlist?list=${YOUTUBE_PLAYLIST_ID}`;

const VIDEO_LINK = 'a[href*="/watch?v="]:not([href*="list="])';

function videoIdOf(href: string | null): string {
    return new URL(href ?? "", "https://www.youtube.com").searchParams.get("v") ?? "";
}

async function isShown(locator: Locator, timeout = UI_TIMEOUT_MS): Promise<boolean> {
    return await locator
        .first()
        .waitFor({ state: "visible", timeout })
        .then(
            () => true,
            () => false,
        );
}

async function requireTruth(page: Page, timeoutMs: number): Promise<YoutubePlayerGroundTruth> {
    const truth = await readYoutubeTruth(page, timeoutMs);
    if (truth && hasPlayableFormats(truth)) return truth;
    throw new InconclusiveError(
        `YouTube gave no formats for ${page.url()} (${truth?.playabilityStatus ?? "no player response"})`,
    );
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

const youtubeQualityMenu: LiveCheck = {
    name: "youtube-quality-menu",
    kind: "page-ui",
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

async function readPlaylistManifestIds(serviceWorker: Worker): Promise<string[]> {
    return await serviceWorker.evaluate(async (key) => {
        const stored = (await chrome.storage.local.get(key)) as Record<
            string,
            { data?: { items?: { videoId: string }[] } } | undefined
        >;
        return (stored[key]?.data?.items ?? []).map((item) => item.videoId);
    }, `youtube:playlist:${YOUTUBE_PLAYLIST_ID}`);
}

const youtubePlaylist: LiveCheck = {
    name: "youtube-playlist",
    kind: "page-ui",
    url: YOUTUBE_PLAYLIST_URL,
    extraArgs: BLOCK_YOUTUBE_VIDEO_ARGS,
    async run({ page, navigate, timeoutMs, serviceWorker }) {
        await navigate(YOUTUBE_PLAYLIST_URL);
        const card = page.locator("#TubeSize-Playlist-Host .card");
        if (!(await isShown(card))) {
            throw new Error(
                "The playlist card never appeared (selectors: src/entrypoints/content/playlistSummary/youtubePlaylistAnchor.ts)",
            );
        }

        const listedHrefs = await page
            .locator(`a[href*="/watch?v="][href*="list=${YOUTUBE_PLAYLIST_ID}"]`)
            .evaluateAll((links) => links.map((link) => link.getAttribute("href")));
        const listed = [...new Set(listedHrefs.map(videoIdOf))];
        if (listed.length === 0) {
            throw new InconclusiveError(`YouTube listed no videos on ${YOUTUBE_PLAYLIST_URL}`);
        }

        await card.getByRole("button", { name: "Estimate playlist" }).click();
        const error = card.getByRole("alert");
        if (!(await isShown(card.locator(".tier").or(error), PLAYLIST_TIMEOUT_MS))) {
            throw new Error("The playlist card never finished estimating");
        }
        if (await error.isVisible()) {
            const message = (await error.innerText()).replaceAll(/\s+/g, " ");
            const isUpstream = /sign in required|too many requests|connection issue/i.test(message);
            throw new (isUpstream ? InconclusiveError : Error)(
                `The playlist card appeared, but estimating failed: ${message}`,
            );
        }
        // Skips the "2/3 videos" label that sits between a tier's name and its size.
        const cardText = await card
            .locator(".tier")
            .evaluateAll((tiers) =>
                tiers
                    .map((tier) =>
                        [".res", ".size"]
                            .map((part) => tier.querySelector(part)?.textContent ?? "")
                            .join(" "),
                    )
                    .join("\n"),
            );

        const found = await readPlaylistManifestIds(serviceWorker);
        if (found.toSorted().join() !== listed.toSorted().join()) {
            throw new Error(
                `YouTube lists ${listed.length} videos (${listed.join(", ")}), but TubeSize found ${found.length} (${found.join(", ")})`,
            );
        }

        const videos: YoutubePlayerGroundTruth[] = [];
        for (const id of listed) {
            await navigate(`https://www.youtube.com/watch?v=${id}`);
            videos.push(await requireTruth(page, timeoutMs));
        }
        const tiers = assertPlaylistTotals(cardText, videos);
        return {
            detail: `Card shown, ${found.length} of ${listed.length} videos counted, ${tiers} totals match`,
            url: YOUTUBE_PLAYLIST_URL,
        };
    },
};

type HoverPreview = { sizes: number } | { note: string } | null;

async function hoverPreview(page: Page, target: Locator): Promise<HoverPreview> {
    const host = page.locator("#TubeSize-Hover-Host");
    await page.mouse.move(0, 0);
    await host.waitFor({ state: "detached", timeout: UI_TIMEOUT_MS });
    await target.hover({ timeout: UI_TIMEOUT_MS });
    const tiers = host.locator(".tier");
    const note = host.locator(".note");
    if (!(await isShown(tiers.or(note)))) return null;
    if (await note.isVisible()) return { note: await note.innerText() };
    const text = (await tiers.allInnerTexts()).join("\n");
    return { sizes: parsePopupFormatRows(text).length };
}

async function checkHoverPreview(
    { page, serviceWorker }: LiveCheckContext,
    scope: string,
): Promise<void> {
    const thumbnails = page
        .locator(`${scope} ${VIDEO_LINK}:visible`)
        .filter({ has: page.locator("img"), hasNot: page.locator("h3") });
    if (!(await isShown(thumbnails))) throw new Error("found no video thumbnails to hover");

    let note = "";
    for (let i = 0; i < Math.min(HOVER_CANDIDATES, await thumbnails.count()); i++) {
        const thumbnail = thumbnails.nth(i);
        const id = videoIdOf(await thumbnail.getAttribute("href"));
        const preview = await hoverPreview(page, thumbnail);
        if (!preview) {
            throw new Error(
                "hovering a thumbnail showed no preview (selectors: src/entrypoints/content/hoverPreview/youtubeCardTarget.ts)",
            );
        }
        if ("note" in preview) {
            note = preview.note;
            continue;
        }
        if (preview.sizes === 0) throw new Error("the preview appeared without any sizes");
        if (!(await readMediaCacheKeys(serviceWorker)).includes(`youtube:${id}`)) {
            throw new Error(`the preview for ${id} belongs to another video`);
        }

        const title = page.locator(`h3 a[href*="${id}"]:visible, a[href*="${id}"]:visible:has(h3)`);
        const titlePreview = await hoverPreview(page, title.first());
        if (!titlePreview || "note" in titlePreview) {
            throw new Error("thumbnails show a preview, but hovering the title does not");
        }
        if (titlePreview.sizes === 0) {
            throw new Error("hovering the title showed a preview without any sizes");
        }
        return;
    }
    throw new InconclusiveError(`the preview appeared, but only said "${note}"`);
}

const youtubeHover: LiveCheck = {
    name: "youtube-hover",
    kind: "page-ui",
    url: YOUTUBE_SEARCH_URL,
    extraArgs: BLOCK_YOUTUBE_VIDEO_ARGS,
    async run(ctx) {
        const surfaces = [
            { name: "search", url: YOUTUBE_SEARCH_URL, scope: "body" },
            { name: "channel", url: YOUTUBE_CHANNEL_URL, scope: "body" },
            { name: "sidebar", url: YOUTUBE_VOD_URL, scope: "#secondary" },
        ];
        const passed = await runParts(
            surfaces.map(({ name, url, scope }) => ({
                name,
                async run() {
                    await ctx.navigate(url);
                    await checkHoverPreview(ctx, scope);
                },
            })),
        );
        return { detail: `Preview shown over thumbnails and titles (${passed})` };
    },
};

export const YOUTUBE_PAGE_CHECKS: readonly LiveCheck[] = [
    youtubeQualityMenu,
    youtubePlaylist,
    youtubeHover,
];
