import type { PlaylistEstimate } from "@app-types/platforms.types";
import { formatDisplaySizes } from "@lib/format";
import {
    getMediaEstimateErrorCode,
    isExpectedMediaEstimateError,
    MEDIA_ESTIMATE_ERROR_TITLE_KEYS,
    type MediaEstimateErrorCode,
} from "@lib/mediaEstimateError";
import { parsePlatformUrl } from "@lib/platformUrl";
import { projectPlaylistFormats, requestPlaylistEstimate } from "@lib/playlistEstimate";
import van from "vanjs-core";

import { getLanguage } from "@/i18n/language";
import { t } from "@/i18n/t";

import playlistSummaryCss from "@styles/playlistSummary.css?inline";

const HOST_ID = "TubeSize-Playlist-Host";
const ANCHOR_SEL =
    "yt-page-header-view-model yt-flexible-actions-view-model, ytd-playlist-header-renderer .play-menu";
const { button, div, p, section, span, style } = van.tags;

const isVisible = (e: Element) =>
    e.isConnected &&
    !e.closest("[hidden]") &&
    e.getBoundingClientRect().width > 0 &&
    getComputedStyle(e).visibility !== "hidden";

function findAnchor(): Element | null {
    const browses = [...document.querySelectorAll("ytd-browse[page-subtype='playlist']")];
    const scope: ParentNode =
        browses.find(isVisible) ?? browses.find((b) => !b.closest("[hidden]")) ?? document;
    const all = [...scope.querySelectorAll(ANCHOR_SEL)];
    const shown = all.filter((c) => !c.closest("[hidden]"));
    return (
        all.find(isVisible) ??
        shown.find((c) => !c.classList.contains("small-screen-form")) ??
        shown[0] ??
        null
    );
}

function isLightHeader(anchor: Element): boolean {
    const h = anchor
        .closest("yt-page-header-view-model, ytd-playlist-header-renderer")
        ?.querySelector("h1, yt-dynamic-text-view-model, yt-dynamic-sizing-formatted-string");
    const m = h && /rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/.exec(getComputedStyle(h).color);
    return Boolean(
        m && (0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3])) / 255 < 0.45,
    );
}

export function unmountPlaylistSummary(): void {
    document.querySelector(`#${HOST_ID}`)?.remove();
}

export function createYoutubePlaylistSummaryController() {
    let activeAbort: AbortController | undefined;
    let observer: MutationObserver | undefined;
    let rafId: number | undefined;
    let activeUrl = "";
    let estimate: PlaylistEstimate | null = null;
    let errorCode: MediaEstimateErrorCode | undefined;
    let isLoading = false;

    const syncMount = () => {
        if (rafId !== undefined) return;
        rafId = requestAnimationFrame(() => {
            rafId = undefined;
            const anchor = activeUrl ? findAnchor() : null;
            const host = document.querySelector<HTMLDivElement>(`#${HOST_ID}`);
            if (anchor && (!host || host.previousElementSibling !== anchor)) render();
        });
    };

    const stop = () => {
        activeAbort?.abort();
        observer?.disconnect();
        window.removeEventListener("resize", syncMount);
        if (rafId !== undefined) cancelAnimationFrame(rafId);
        activeAbort = observer = rafId = errorCode = undefined;
        activeUrl = "";
        estimate = null;
        isLoading = false;
        unmountPlaylistSummary();
    };

    const run = async (intent: "peek" | "start") => {
        if (!activeUrl) return;
        activeAbort?.abort();
        const ctrl = (activeAbort = new AbortController());
        if (intent === "start") {
            errorCode = undefined;
            isLoading = true;
            render();
        }
        try {
            const result = await requestPlaylistEstimate(activeUrl, { intent });
            if (ctrl.signal.aborted) return;
            isLoading = false;
            if (result) {
                estimate = result;
                render();
            }
        } catch (err) {
            if (ctrl.signal.aborted) return;
            isLoading = false;
            if (intent === "start") {
                errorCode = getMediaEstimateErrorCode(err);
                render();
            }
            if (!isExpectedMediaEstimateError(err)) console.error("[content] Playlist failed", err);
        }
    };

    const actionButton = (cls: string, text: string) =>
        button({ class: cls, type: "button", onclick: () => void run("start") }, text);

    const render = () => {
        const anchor = activeUrl ? findAnchor() : null;
        if (!anchor) return;
        const host = document.querySelector<HTMLDivElement>(`#${HOST_ID}`) ?? div({ id: HOST_ID });
        if (host.previousElementSibling !== anchor) anchor.insertAdjacentElement("afterend", host);

        const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
        const styleEl = root.querySelector("style") ?? style(playlistSummaryCss);
        if (styleEl.textContent !== playlistSummaryCss) styleEl.textContent = playlistSummaryCss;

        const lang = getLanguage();
        let body: HTMLElement | HTMLElement[];

        if (errorCode) {
            body = div(
                { class: "banner", role: "alert" },
                span(t(MEDIA_ESTIMATE_ERROR_TITLE_KEYS[errorCode])),
                actionButton("small-btn", t("common_retry")),
            );
        } else if (isLoading) {
            body = div(
                { class: "loading" },
                span({ class: "spinner", "aria-hidden": "true" }),
                span({ class: "hint" }, t("hoverPreview_estimating")),
            );
        } else if (!estimate) {
            body = div(
                { class: "cta" },
                actionButton("primary-btn", t("playlist_estimateButton")),
                p({ class: "hint" }, t("playlist_estimateHint")),
            );
        } else {
            const est = estimate;
            const rows = projectPlaylistFormats(est.formats, { includeAudio: true }).map((f) =>
                div(
                    { class: "tier" },
                    div(
                        { class: "tier-start" },
                        span(
                            { class: "res", dir: "ltr" },
                            f.resolution > 0 ? `${f.resolution}p` : t("common_video"),
                        ),
                        est.counts.estimated > 0 && f.videoCount < est.counts.estimated
                            ? span(
                                  { class: "partial", dir: "auto" },
                                  t("playlist_partialTier", [f.videoCount, est.counts.estimated]),
                              )
                            : null,
                    ),
                    span({ class: "size", dir: "ltr" }, formatDisplaySizes(f).primary),
                ),
            );
            const notes = [
                est.counts.skipped > 0 && t("playlist_skippedNote", [est.counts.skipped]),
                est.counts.truncated && t("playlist_truncatedNote", [est.counts.discovered]),
            ].filter(Boolean);
            body = [
                div({ class: "heading" }, t("playlist_summaryTitle")),
                div({ class: "tiers" }, rows),
                ...(notes.length > 0 ? [p({ class: "note" }, notes.join(" · "))] : []),
            ];
        }

        const card = section(
            {
                class: "card",
                lang,
                dir: lang === "ar" ? "rtl" : "ltr",
                "data-theme": isLightHeader(anchor) ? "light" : "dark",
                "aria-label": t("playlist_summaryTitle"),
            },
            body,
        );
        root.replaceChildren(styleEl, card);
    };

    return {
        onNavigate: (url: string) => {
            stop();
            if (parsePlatformUrl(url)?.kind !== "playlist") return;
            activeUrl = url;
            if (document.body) {
                observer = new MutationObserver(syncMount);
                observer.observe(document.body, {
                    childList: true,
                    subtree: true,
                    attributes: true,
                    attributeFilter: ["hidden"],
                });
                window.addEventListener("resize", syncMount, { passive: true });
            }
            render();
            void run("peek");
        },
        dispose: stop,
    };
}
