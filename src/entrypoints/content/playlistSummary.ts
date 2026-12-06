import type { PlaylistEstimateSnapshot } from "@app-types/platforms.types";
import { formatDisplaySizes } from "@lib/format";
import {
    getMediaEstimateErrorCode,
    isExpectedMediaEstimateError,
    MEDIA_ESTIMATE_ERROR_TITLE_KEYS,
    type MediaEstimateErrorCode,
} from "@lib/mediaEstimateError";
import { parsePlatformUrl } from "@lib/platformUrl";
import {
    observePlaylistEstimate,
    projectPlaylistFormats,
    requestPlaylistEstimate,
} from "@lib/playlistEstimate";

import { getLanguage } from "@/i18n/language";
import { t } from "@/i18n/t";
import { type BackgroundResponse, onTabMessage } from "@/messaging";

import playlistSummaryCss from "@styles/playlistSummary.css?inline";

const HOST_ID = "TubeSize-Playlist-Host";
const YT_INITIAL_DATA_REGEX = /\bytInitialData\s*=\s*\{/;
const YTCFG_SET_REGEX = /ytcfg\.set\s*\(\s*\{/;
const ACTION_ROW_SELECTORS = [
    "yt-page-header-view-model yt-flexible-actions-view-model",
    "ytd-playlist-header-renderer .play-menu",
] as const;

export type PlaylistSummaryController = {
    onNavigate: (url: string, isInitialLoad?: boolean) => void;
    dispose: () => void;
};

function scrapeYoutubeInitialData(isInitialLoad: boolean): string | undefined {
    if (!isInitialLoad) return undefined;
    const scripts = [...document.scripts];
    const dataScript = scripts.find((s) => YT_INITIAL_DATA_REGEX.test(s.textContent))?.textContent;
    if (!dataScript) return undefined;
    const cfgScript = scripts.find(
        (s) => s.textContent !== dataScript && YTCFG_SET_REGEX.test(s.textContent),
    )?.textContent;
    return cfgScript ? `${cfgScript}\n${dataScript}` : dataScript;
}

function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function hasHiddenAncestor(element: Element): boolean {
    for (let cur: Element | null = element; cur; cur = cur.parentElement) {
        if (cur.hasAttribute("hidden")) return true;
        const { display, visibility } = getComputedStyle(cur);
        if (display === "none" || visibility === "hidden") return true;
    }
    return false;
}

function isVisible(element: Element): boolean {
    if (!element.isConnected || hasHiddenAncestor(element)) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
}

function findPlaylistActionAnchor(): Element | null {
    const browses = [...document.querySelectorAll("ytd-browse[page-subtype='playlist']")];
    const scope: ParentNode =
        browses.find(isVisible) ?? browses.find((b) => !hasHiddenAncestor(b)) ?? document;

    const candidates = [...scope.querySelectorAll(ACTION_ROW_SELECTORS.join(", "))];
    if (candidates.length === 0) return null;

    const visible = candidates.find(isVisible);
    if (visible) return visible;

    const nonHidden = candidates.filter((c) => !hasHiddenAncestor(c));
    return (
        nonHidden.find((c) => !c.classList.contains("small-screen-form")) ?? nonHidden[0] ?? null
    );
}

function isLightHeader(anchor: Element): boolean {
    const heading = anchor
        .closest("yt-page-header-view-model, ytd-playlist-header-renderer")
        ?.querySelector("h1, yt-dynamic-text-view-model, yt-dynamic-sizing-formatted-string");
    if (!heading) return false;
    const match = /rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/.exec(getComputedStyle(heading).color);
    if (!match) return false;
    return (
        (0.2126 * Number(match[1]) + 0.7152 * Number(match[2]) + 0.0722 * Number(match[3])) / 255 <
        0.45
    );
}

function ensureHostMounted(): { host: HTMLDivElement; anchor: Element } | null {
    const anchor = findPlaylistActionAnchor();
    if (!anchor) return null;
    let host = document.querySelector<HTMLDivElement>(`#${HOST_ID}`);
    if (!host) {
        host = el("div");
        host.id = HOST_ID;
    }
    if (host.previousElementSibling !== anchor) {
        anchor.insertAdjacentElement("afterend", host);
    }
    return { host, anchor };
}

function registerYoutubeContinuationProxy(): () => void {
    return onTabMessage(
        "fetchYoutubeContinuation",
        async ({ data }): Promise<BackgroundResponse<unknown>> => {
            if (location.hostname !== "www.youtube.com" && location.hostname !== "youtube.com") {
                return {
                    success: false,
                    message: "Not a YouTube tab",
                    errorCode: "unsupported_url",
                };
            }
            try {
                const headers: Record<string, string> = {
                    "Content-Type": "application/json",
                    "Accept-Language": "en-US,en;q=0.9",
                    ...(data.visitorData && { "X-Goog-Visitor-Id": data.visitorData }),
                };
                const res = await fetch(
                    `/youtubei/v1/browse?key=${encodeURIComponent(data.innertubeKey)}`,
                    {
                        method: "POST",
                        credentials: "include",
                        headers,
                        body: JSON.stringify({
                            context: {
                                client: { clientName: "WEB", clientVersion: data.clientVersion },
                            },
                            continuation: data.token,
                        }),
                        signal: AbortSignal.timeout(15_000),
                    },
                );
                if (!res.ok) {
                    const errorCode: MediaEstimateErrorCode =
                        res.status === 429
                            ? "rate_limited"
                            : res.status === 403
                              ? "restricted_content"
                              : res.status === 404
                                ? "unavailable"
                                : "network_error";
                    return {
                        success: false,
                        message: `YouTube playlist continuation: HTTP ${res.status}`,
                        errorCode,
                    };
                }
                return { success: true, data: (await res.json()) as unknown };
            } catch (err) {
                return {
                    success: false,
                    message: err instanceof Error ? err.message : String(err),
                    errorCode: "network_error",
                };
            }
        },
    );
}

export function unmountPlaylistSummary(): void {
    document.querySelector(`#${HOST_ID}`)?.remove();
}

export function createYoutubePlaylistSummaryController(): PlaylistSummaryController {
    let activeAbort: AbortController | undefined;
    let mountObserver: MutationObserver | undefined;
    let resizeRafId: number | undefined;
    let resizeListener: (() => void) | undefined;
    const removeContinuationProxy = registerYoutubeContinuationProxy();

    let activeUrl = "";
    let initialHtml: string | undefined;
    let latestSnapshot: PlaylistEstimateSnapshot | undefined;
    let errorCode: MediaEstimateErrorCode | undefined;
    let isStarting = false;
    let isPlaylistPage = false;

    const stopWatchers = () => {
        mountObserver?.disconnect();
        mountObserver = undefined;
        if (resizeListener) {
            window.removeEventListener("resize", resizeListener);
            resizeListener = undefined;
        }
        if (resizeRafId !== undefined) {
            cancelAnimationFrame(resizeRafId);
            resizeRafId = undefined;
        }
    };

    const stop = () => {
        activeAbort?.abort();
        activeAbort = undefined;
        stopWatchers();
        isPlaylistPage = false;
        activeUrl = "";
        initialHtml = undefined;
        latestSnapshot = undefined;
        errorCode = undefined;
        isStarting = false;
        unmountPlaylistSummary();
    };

    const render = () => {
        if (!isPlaylistPage) return;
        const mounted = ensureHostMounted();
        if (!mounted) return;

        const { host, anchor } = mounted;
        const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
        const style = root.querySelector("style") ?? el("style");
        style.textContent = playlistSummaryCss;

        const lang = getLanguage();
        const card = el("section", "card");
        card.lang = lang;
        card.dir = lang === "ar" ? "rtl" : "ltr";
        card.dataset.theme = isLightHeader(anchor) ? "light" : "dark";
        card.setAttribute("aria-label", t("playlist_summaryTitle"));

        if (errorCode) {
            const banner = el("div", "banner");
            banner.setAttribute("role", "alert");
            const retryBtn = el("button", "small-btn", t("common_retry"));
            retryBtn.type = "button";
            retryBtn.addEventListener("click", () => startObserve("poll"));
            banner.append(
                el("span", undefined, t(MEDIA_ESTIMATE_ERROR_TITLE_KEYS[errorCode])),
                retryBtn,
            );
            card.append(banner);
            root.replaceChildren(style, card);
            return;
        }

        const snapshot = latestSnapshot;
        if (!snapshot || snapshot.status === "idle") {
            const cta = el("div", "cta");
            const btn = el(
                "button",
                "primary-btn",
                isStarting ? t("hoverPreview_estimating") : t("playlist_estimateButton"),
            );
            btn.type = "button";
            btn.disabled = isStarting;
            btn.addEventListener("click", () => startObserve("poll"));
            cta.append(btn, el("p", "hint", t("playlist_estimateHint")));
            card.append(cta);
            root.replaceChildren(style, card);
            return;
        }

        const header = el("div", "header");
        header.append(el("span", "heading", t("playlist_summaryTitle")));
        const doneCount = Math.min(
            snapshot.counts.discovered,
            snapshot.counts.estimated + snapshot.counts.skipped,
        );
        if (snapshot.status === "running") {
            header.append(
                el(
                    "span",
                    "status-text",
                    t("playlist_estimating", [doneCount, snapshot.counts.discovered]),
                ),
            );
        }
        card.append(header);

        if (snapshot.status === "running") {
            const track = el("div", "progress-track");
            const fill = el("div", "progress-fill");
            fill.style.width = `${snapshot.counts.discovered > 0 ? Math.round((doneCount / snapshot.counts.discovered) * 100) : 0}%`;
            track.append(fill);
            card.append(track);
        }

        if (snapshot.status === "paused_rate_limited") {
            const banner = el("div", "banner");
            banner.setAttribute("role", "alert");
            const resumeBtn = el("button", "small-btn", t("playlist_resume"));
            resumeBtn.type = "button";
            resumeBtn.addEventListener("click", () => startObserve("resume"));
            banner.append(el("span", undefined, t("playlist_rateLimited")), resumeBtn);
            card.append(banner);
        }

        const formats = projectPlaylistFormats(snapshot.formats, { includeAudio: true });
        if (formats.length > 0) {
            const estimatedTotal = snapshot.counts.estimated;
            const tiers = el("div", "tiers");
            for (const format of formats) {
                const row = el("div", "tier");
                const start = el("div", "tier-start");
                const res = el(
                    "span",
                    "res",
                    format.resolution > 0 ? `${format.resolution}p` : t("common_video"),
                );
                res.dir = "ltr";
                start.append(res);

                if (estimatedTotal > 0 && format.videoCount < estimatedTotal) {
                    const partial = el(
                        "span",
                        "partial",
                        t("playlist_partialTier", [format.videoCount, estimatedTotal]),
                    );
                    partial.dir = "auto";
                    start.append(partial);
                }

                const size = el("span", "size", formatDisplaySizes(format).primary);
                size.dir = "ltr";
                row.append(start, size);
                tiers.append(row);
            }
            card.append(tiers);
        }

        const notes: string[] = [];
        if (snapshot.counts.skipped > 0) {
            notes.push(t("playlist_skippedNote", [snapshot.counts.skipped]));
        }
        if (snapshot.counts.truncated) {
            notes.push(t("playlist_truncatedNote", [snapshot.counts.discovered]));
        }
        if (notes.length > 0) card.append(el("p", "note", notes.join(" · ")));

        root.replaceChildren(style, card);
    };

    const scheduleSyncMount = () => {
        if (resizeRafId !== undefined) return;
        resizeRafId = requestAnimationFrame(() => {
            resizeRafId = undefined;
            if (!isPlaylistPage) return;
            const anchor = findPlaylistActionAnchor();
            const host = document.querySelector<HTMLDivElement>(`#${HOST_ID}`);
            if (anchor && (!host || host.previousElementSibling !== anchor)) render();
        });
    };

    const startWatchers = () => {
        stopWatchers();
        if (!document.body) return;
        mountObserver = new MutationObserver(() => {
            if (isPlaylistPage) scheduleSyncMount();
        });
        mountObserver.observe(document.body, { childList: true, subtree: true });
        for (const browse of document.querySelectorAll("ytd-browse[page-subtype='playlist']")) {
            mountObserver.observe(browse, { attributes: true, attributeFilter: ["hidden"] });
        }
        resizeListener = scheduleSyncMount;
        window.addEventListener("resize", resizeListener, { passive: true });
    };

    const startObserve = (intent: "poll" | "resume") => {
        if (!activeUrl) return;
        activeAbort?.abort();
        const controller = new AbortController();
        activeAbort = controller;

        errorCode = undefined;
        isStarting = true;
        render();

        const html = initialHtml;
        initialHtml = undefined;

        void observePlaylistEstimate(
            activeUrl,
            (snapshot) => {
                if (controller.signal.aborted) return;
                isStarting = false;
                latestSnapshot = snapshot;
                render();
            },
            { signal: controller.signal, html, intent },
        ).catch((err) => {
            if (controller.signal.aborted) return;
            isStarting = false;
            errorCode = getMediaEstimateErrorCode(err);
            render();
            if (!isExpectedMediaEstimateError(err)) {
                console.error("[content] Playlist estimate failed", err);
            }
        });
    };

    const peekCachedOrRunning = async (url: string) => {
        activeAbort?.abort();
        const controller = new AbortController();
        activeAbort = controller;

        try {
            const snapshot = await requestPlaylistEstimate(url, { intent: "peek" });
            if (controller.signal.aborted) return;
            latestSnapshot = snapshot;
            render();
            if (snapshot.status === "running") startObserve("poll");
        } catch (err) {
            if (controller.signal.aborted || isExpectedMediaEstimateError(err)) return;
            console.error("[content] Playlist cache peek failed", err);
        }
    };

    return {
        onNavigate: (url, isInitialLoad = false) => {
            stop();
            const parsed = parsePlatformUrl(url);
            if (parsed?.kind !== "playlist") return;
            isPlaylistPage = true;
            activeUrl = url;
            initialHtml = scrapeYoutubeInitialData(isInitialLoad);
            startWatchers();
            render();
            void peekCachedOrRunning(url);
        },
        dispose: () => {
            stop();
            removeContinuationProxy();
        },
    };
}
