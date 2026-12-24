import type { PlaylistEstimate } from "@app-types/platforms.types";
import type { PlaylistProgress } from "@app-types/types";
import { projectPlaylistSummary } from "@shared/domain/mediaEstimate";
import {
    MEDIA_ESTIMATE_ERROR_TITLE_KEYS,
    type MediaEstimateErrorCode,
} from "@shared/domain/mediaEstimateError";
import { formatDisplaySizes } from "@shared/utils/format";
import van from "vanjs-core";

import { getLanguage } from "@/i18n/language";
import { t, tPlural } from "@/i18n/t";

import { mountShadowHost, unmountShadowHost } from "../shadowHost";
import logoUrl from "./logo.png?inline";

import playlistSummaryCss from "@styles/playlistSummary.css?inline";

export const PLAYLIST_SUMMARY_HOST_ID = "TubeSize-Playlist-Host";
const { button, div, img, p, section, span } = van.tags;

export type PlaylistSummaryViewState =
    | { phase: "idle" }
    | { phase: "loading"; progress?: PlaylistProgress }
    | { phase: "error"; errorCode: MediaEstimateErrorCode }
    | { phase: "ready"; estimate: PlaylistEstimate };

export function unmountPlaylistSummary(): void {
    unmountShadowHost(PLAYLIST_SUMMARY_HOST_ID);
}

function showProgress(loading: Element, { completed, total }: PlaylistProgress): void {
    loading.querySelector(".loading-label")!.textContent = t("playlist_estimating");
    loading.querySelector(".count")!.textContent = `${completed} / ${total}`;
    const bar = loading.querySelector<HTMLElement>(".progress")!;
    bar.setAttribute("aria-valuemax", String(total));
    bar.setAttribute("aria-valuenow", String(completed));
    bar.querySelector<HTMLElement>(".fill")!.style.width = `${(completed / total) * 100}%`;
}

function loadingBox(progress?: PlaylistProgress): HTMLElement {
    const box = div(
        { class: "loading" },
        div(
            { class: "loading-text" },
            span({ class: "loading-label" }, t("playlist_finding")),
            span({ class: "count", dir: "ltr" }),
        ),
        div(
            {
                class: "progress",
                role: "progressbar",
                "aria-label": t("playlist_summaryTitle"),
                "aria-valuemin": "0",
            },
            div({ class: "fill" }),
        ),
    );
    if (progress) showProgress(box, progress);
    return box;
}

export function renderPlaylistSummary(
    state: PlaylistSummaryViewState,
    options: {
        anchor: Element;
        onStart: () => void;
    },
): void {
    const { anchor, onStart } = options;
    if (state.phase === "loading" && state.progress) {
        // Update the mounted bar in place, so its width can animate.
        const host = document.querySelector(`#${PLAYLIST_SUMMARY_HOST_ID}`);
        const loading = host?.shadowRoot?.querySelector(".loading");
        if (loading && host?.previousElementSibling === anchor) {
            showProgress(loading, state.progress);
            return;
        }
    }
    const lang = getLanguage();
    const actionButton = (cls: string, text: string) =>
        button({ class: cls, type: "button", onclick: onStart }, text);

    let title = t("playlist_summaryTitle");
    let body: HTMLElement | HTMLElement[];

    if (state.phase === "error") {
        body = div(
            { class: "banner", role: "alert" },
            span(t(MEDIA_ESTIMATE_ERROR_TITLE_KEYS[state.errorCode])),
            actionButton("small-btn", t("common_retry")),
        );
    } else if (state.phase === "loading") {
        body = loadingBox(state.progress);
    } else if (state.phase === "idle") {
        body = [
            actionButton("primary-btn", t("playlist_estimateButton")),
            p({ class: "attribution" }, t("playlist_cardAttribution")),
        ];
    } else {
        const videoCount = state.estimate.counts.estimated;
        title += ` · ${tPlural("common_videosCount", videoCount, [videoCount])}`;
        const { formats, noteText } = projectPlaylistSummary(state.estimate, {
            includeAudio: true,
        });
        const rows = formats.map((f) =>
            div(
                { class: "tier" },
                div(
                    { class: "tier-start" },
                    span({ class: "res", dir: "ltr" }, f.resolutionLabel),
                    f.partialLabel ? span({ class: "partial", dir: "auto" }, f.partialLabel) : null,
                ),
                span({ class: "size", dir: "ltr" }, formatDisplaySizes(f).primary),
            ),
        );
        body = [
            div({ class: "tiers" }, rows),
            ...(noteText ? [p({ class: "note" }, noteText)] : []),
        ];
    }

    const card = section(
        {
            class: "card",
            lang,
            dir: lang === "ar" ? "rtl" : "ltr",
            "aria-label": t("playlist_summaryTitle"),
        },
        div(
            { class: "header" },
            img({ class: "logo", src: logoUrl, alt: "", width: 24, height: 24 }),
            span({ class: "brand", dir: "ltr" }, "TubeSize"),
            span({ class: "title" }, title),
        ),
        body,
    );

    mountShadowHost({
        id: PLAYLIST_SUMMARY_HOST_ID,
        css: playlistSummaryCss,
        content: card,
        attach: (host) => {
            if (host.previousElementSibling !== anchor) {
                anchor.insertAdjacentElement("afterend", host);
            }
        },
    });
}
