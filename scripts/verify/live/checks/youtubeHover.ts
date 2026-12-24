import type { Locator, Page } from "@playwright/test";

import { readMediaCacheKeys } from "../../browser/launch";
import { parsePopupFormatRows } from "../helpers/popup";
import { BLOCK_YOUTUBE_VIDEO_ARGS, YOUTUBE_VOD_URL } from "../helpers/youtube";
import { isShown, runParts, UI_TIMEOUT_MS, VIDEO_LINK, videoIdOf } from "../helpers/youtubeUi";
import { InconclusiveError, type LiveCheck, type LiveCheckContext } from "../types";

const HOVER_CANDIDATES = 3;
const YOUTUBE_CHANNEL_URL = "https://www.youtube.com/@BlenderOfficial/videos";
const YOUTUBE_SEARCH_URL = "https://www.youtube.com/results?search_query=blender+open+movie";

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

export const youtubeHover: LiveCheck = {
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
