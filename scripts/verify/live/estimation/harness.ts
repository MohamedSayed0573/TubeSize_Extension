import { expect, type Page, type Response as PlaywrightResponse } from "@playwright/test";

import { readMediaCacheKeys } from "../../browser";
import {
    BotGateError,
    InconclusiveError,
    type LiveCheck,
    type LiveCheckContext,
    type LiveCheckKind,
    NETWORK_INCONCLUSIVE_RE,
} from "../types";
import { PopupUpstreamError, waitForRealPopupReady } from "./popup";

// Live estimates download sample segments while the page's own player streams, so
// a slow network can need well over 15s. The wait ends as soon as the popup settles.
const POPUP_SETTLE_TIMEOUT_MS = 45_000;

export interface ObservedManifest {
    url: string;
    contentType: string;
    body: string;
}

export interface LivePrepareResult {
    videoDurationSeconds?: number;
    directVideoUrl?: string;
    embedVideoId?: string;
    /**
     * Independent proof that the media is playable (a live master playlist, the
     * page's own player response). Asked only after the popup claims otherwise,
     * so a stream that just ended is not blamed on the extractor. With proof,
     * that popup error fails the check instead of reading as an upstream issue.
     */
    confirmPlayable?: () => Promise<string | undefined>;
}

export interface EstimationCheckSpec {
    name: string;
    kind: LiveCheckKind;
    url: string | (() => Promise<string>);
    /**
     * The popup error code that proves the extractor still parsed a bot-gated
     * page. When set, a gate does not end the check: any error the popup does
     * not blame on the site still fails, so markup changes surface on CI IPs.
     */
    gatedPopupCode?: string;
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
    let matchedUrl: string | undefined;
    try {
        await expect
            .poll(
                () => {
                    matchedUrl = page
                        .frames()
                        .find((frame) => pattern.test(frame.url()))
                        ?.url();
                    return matchedUrl;
                },
                { timeout: timeoutMs },
            )
            .toBeDefined();
        return matchedUrl!;
    } catch {
        throw new InconclusiveError(
            `Timed out waiting for embedded player frame matching ${pattern} on ${page.url()}`,
        );
    }
}

export async function contradictUpstreamError(
    err: unknown,
    confirmPlayable: LivePrepareResult["confirmPlayable"],
): Promise<unknown> {
    if (!(err instanceof PopupUpstreamError) || !err.claimsUnavailable) return err;
    let evidence: string | undefined;
    try {
        evidence = await confirmPlayable?.();
    } catch {
        // A failed re-check proves nothing either way.
    }
    if (!evidence) return err;
    return new Error(`${err.message}; but ${evidence}, so the extractor is broken`);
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
                let gate: BotGateError | undefined;
                try {
                    await ctx.navigate(targetUrl);
                } catch (err) {
                    if (!(err instanceof BotGateError) || !spec.gatedPopupCode) throw err;
                    gate = err;
                }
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

                const popupText = await ctx
                    .withToolbarPopup(
                        async (popupPage) =>
                            await waitForRealPopupReady(popupPage, POPUP_SETTLE_TIMEOUT_MS),
                    )
                    .catch(async (err: unknown) => {
                        if (
                            gate &&
                            err instanceof PopupUpstreamError &&
                            err.code === spec.gatedPopupCode
                        ) {
                            throw new InconclusiveError(
                                `${gate.message}. The extractor still parsed the page (${err.code}), but sizes could not be checked`,
                            );
                        }
                        throw await contradictUpstreamError(err, prepared.confirmPlayable);
                    });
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
