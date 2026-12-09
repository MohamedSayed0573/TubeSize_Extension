import type { PlaylistEstimate } from "@app-types/platforms.types";
import { projectPlaylistSummary } from "@shared/domain/mediaEstimate";
import {
    MEDIA_ESTIMATE_ERROR_TITLE_KEYS,
    type MediaEstimateErrorCode,
} from "@shared/domain/mediaEstimateError";
import { formatDisplaySizes } from "@shared/utils/format";
import van from "vanjs-core";

import { getLanguage } from "@/i18n/language";
import { t } from "@/i18n/t";

import { mountShadowHost, unmountShadowHost } from "../shadowHost";

import playlistSummaryCss from "@styles/playlistSummary.css?inline";

export const PLAYLIST_SUMMARY_HOST_ID = "TubeSize-Playlist-Host";
const { button, div, p, section, span } = van.tags;

export type PlaylistSummaryViewState =
    | { phase: "idle" }
    | { phase: "loading" }
    | { phase: "error"; errorCode: MediaEstimateErrorCode }
    | { phase: "ready"; estimate: PlaylistEstimate };

export function unmountPlaylistSummary(): void {
    unmountShadowHost(PLAYLIST_SUMMARY_HOST_ID);
}

export function renderPlaylistSummary(
    state: PlaylistSummaryViewState,
    options: {
        anchor: Element;
        theme: "light" | "dark";
        onStart: () => void;
    },
): void {
    const { anchor, theme, onStart } = options;
    const lang = getLanguage();
    const actionButton = (cls: string, text: string) =>
        button({ class: cls, type: "button", onclick: onStart }, text);

    let body: HTMLElement | HTMLElement[];

    if (state.phase === "error") {
        body = div(
            { class: "banner", role: "alert" },
            span(t(MEDIA_ESTIMATE_ERROR_TITLE_KEYS[state.errorCode])),
            actionButton("small-btn", t("common_retry")),
        );
    } else if (state.phase === "loading") {
        body = div(
            { class: "loading" },
            span({ class: "spinner", "aria-hidden": "true" }),
            span({ class: "hint" }, t("hoverPreview_estimating")),
        );
    } else if (state.phase === "idle") {
        body = div(
            { class: "cta" },
            actionButton("primary-btn", t("playlist_estimateButton")),
            p({ class: "hint" }, t("playlist_estimateHint")),
        );
    } else {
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
            div({ class: "heading" }, t("playlist_summaryTitle")),
            div({ class: "tiers" }, rows),
            ...(noteText ? [p({ class: "note" }, noteText)] : []),
        ];
    }

    const card = section(
        {
            class: "card",
            lang,
            dir: lang === "ar" ? "rtl" : "ltr",
            "data-theme": theme,
            "aria-label": t("playlist_summaryTitle"),
        },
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
