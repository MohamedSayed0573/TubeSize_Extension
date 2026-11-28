import type { Page, Response as PlaywrightResponse, Worker } from "playwright-core";

import {
    InconclusiveError,
    type LiveCheck,
    type LiveCheckContext,
    type LiveCheckKind,
    NETWORK_INCONCLUSIVE_RE,
} from "../types";
import { waitForRealPopupReady } from "./popup";

export interface ObservedManifest {
    url: string;
    contentType: string;
    body: string;
}

export interface LivePrepareResult {
    videoDurationSeconds?: number;
    directVideoUrl?: string;
    embedVideoId?: string;
}

export interface EstimationCheckSpec {
    name: string;
    kind: LiveCheckKind;
    url: string | (() => Promise<string>);
    prepare: (page: Page, timeoutMs: number) => Promise<LivePrepareResult>;
    assertPopup: (ctx: {
        popupText: string;
        mediaCacheKeys: string[];
        manifests: readonly ObservedManifest[];
        prepared: LivePrepareResult;
    }) => Promise<{ detail: string }>;
}

function isManifestResponse(url: string, contentType: string): boolean {
    const lowerUrl = url.toLowerCase();
    const lowerType = contentType.toLowerCase();
    return (
        lowerUrl.includes(".m3u8") ||
        lowerUrl.includes(".mpd") ||
        lowerType.includes("mpegurl") ||
        lowerType.includes("dash+xml")
    );
}

async function readMediaCacheKeys(serviceWorker: Worker): Promise<string[]> {
    return await serviceWorker.evaluate(async () => {
        const all = await chrome.storage.local.get(null);
        return Object.keys(all)
            .filter(
                (key) =>
                    key.startsWith("youtube:") ||
                    key.startsWith("twitch:") ||
                    key.startsWith("kick:") ||
                    key.startsWith("generic:"),
            )
            .sort();
    });
}

export async function waitForBlobVideoLoaded(
    page: Page,
    timeoutMs: number,
): Promise<number | undefined> {
    await page.waitForFunction(
        () => {
            const videos = Array.from(document.querySelectorAll("video"));
            return videos.some((video) => {
                const src = video.getAttribute("src") || video.currentSrc || "";
                const hasDuration = Number.isFinite(video.duration) && video.duration > 0;
                return src.startsWith("blob:") && (video.readyState >= 1 || hasDuration);
            });
        },
        undefined,
        { timeout: timeoutMs },
    );
    return await page.evaluate(() => {
        for (const video of document.querySelectorAll("video")) {
            const src = video.getAttribute("src") || video.currentSrc || "";
            if (src.startsWith("blob:") && Number.isFinite(video.duration) && video.duration > 0) {
                return video.duration;
            }
        }
        return undefined;
    });
}

export async function waitForEmbedFrame(
    page: Page,
    pattern: RegExp,
    timeoutMs: number,
): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const matched = page.frames().find((frame) => pattern.test(frame.url()));
        if (matched) return matched.url();
        await Bun.sleep(150);
    }
    throw new InconclusiveError(
        `Timed out waiting for embedded player frame matching ${pattern} on ${page.url()}`,
    );
}

export function defineEstimationCheck(spec: EstimationCheckSpec): LiveCheck {
    return {
        name: spec.name,
        kind: spec.kind,
        url: typeof spec.url === "string" ? spec.url : "",
        async run(ctx: LiveCheckContext): Promise<{ detail: string; url?: string }> {
            const manifests: ObservedManifest[] = [];
            const pendingReads: Promise<void>[] = [];

            const onResponse = (res: PlaywrightResponse) => {
                const url = res.url();
                const contentType = res.headers()["content-type"] ?? "";
                if (!res.ok() || !isManifestResponse(url, contentType)) return;
                const readPromise = (async () => {
                    try {
                        const body = await res.text();
                        if (body.length > 0 && body.length <= 2_000_000) {
                            manifests.push({ url, contentType, body });
                        }
                    } catch {
                        // Response body may be unavailable if request was cancelled.
                    }
                })();
                pendingReads.push(readPromise);
            };
            ctx.page.on("response", onResponse);

            try {
                const targetUrl = typeof spec.url === "string" ? spec.url : await spec.url();
                await ctx.navigate(targetUrl);
                let prepared: LivePrepareResult;
                try {
                    prepared = await spec.prepare(ctx.page, ctx.timeoutMs);
                } catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    if (NETWORK_INCONCLUSIVE_RE.test(msg)) {
                        throw new InconclusiveError(
                            `Timed out waiting for upstream media on ${targetUrl}: ${msg}`,
                        );
                    }
                    throw err;
                }

                await Promise.race([Promise.allSettled(pendingReads), Bun.sleep(5_000)]);

                const popupText = await ctx.withToolbarPopup(
                    async (popupPage) => await waitForRealPopupReady(popupPage, 15_000),
                );
                const mediaCacheKeys = await readMediaCacheKeys(ctx.serviceWorker);
                const result = await spec.assertPopup({
                    popupText,
                    mediaCacheKeys,
                    manifests,
                    prepared,
                });
                return { detail: result.detail, url: targetUrl };
            } finally {
                ctx.page.off("response", onResponse);
            }
        },
    };
}
