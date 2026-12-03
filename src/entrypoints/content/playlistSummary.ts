import type { PlaylistEstimateSnapshot, PlaylistScope } from "@app-types/platforms.types";
import { formatDisplaySizes } from "@lib/format";
import { selectHoverPreviewFormats } from "@lib/mediaEstimate";
import { isExpectedMediaEstimateError } from "@lib/mediaEstimateError";
import { parsePlatformUrl } from "@lib/platformUrl";
import { observePlaylistEstimate } from "@lib/playlistEstimate";

import { getLanguage } from "@/i18n/language";
import { t } from "@/i18n/t";

import playlistSummaryCss from "@styles/playlistSummary.css?inline";

const HOST_ID = "TubeSize-Playlist-Host";
const YT_INITIAL_DATA_REGEX = /\bytInitialData\s*=\s*\{/;

export type PlaylistSummaryController = {
    onNavigate: (url: string, isInitialLoad?: boolean) => void;
    dispose: () => void;
};

function scrapeYoutubeInitialData(isInitialLoad: boolean): string | undefined {
    if (!isInitialLoad) return undefined;
    return [...document.scripts].find((script) => YT_INITIAL_DATA_REGEX.test(script.textContent))
        ?.textContent;
}

function tierLabel(resolution: number): string {
    if (resolution === 4320) return "8K";
    if (resolution === 2160) return "4K";
    return resolution > 0 ? `${resolution}p` : t("common_video");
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

export function unmountPlaylistSummary(): void {
    document.querySelector(`#${HOST_ID}`)?.remove();
}

export function createYoutubePlaylistSummaryController(): PlaylistSummaryController {
    let activeAbort: AbortController | undefined;
    let activeUrl = "";
    let scope: PlaylistScope = "all";
    let latestSnapshot: PlaylistEstimateSnapshot | undefined;

    const stop = () => {
        activeAbort?.abort();
        activeAbort = undefined;
        latestSnapshot = undefined;
        unmountPlaylistSummary();
    };

    const render = () => {
        if (!document.body || !latestSnapshot) return;
        const snapshot = latestSnapshot;
        const bucket = snapshot.buckets[scope];

        let host = document.querySelector<HTMLDivElement>(`#${HOST_ID}`);
        if (!host) {
            host = el("div");
            host.id = HOST_ID;
            document.body.append(host);
        }

        const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
        const style = root.querySelector("style") ?? el("style");
        style.textContent = playlistSummaryCss;

        const lang = getLanguage();
        const card = el("section", "card");
        card.lang = lang;
        card.dir = lang === "ar" ? "rtl" : "ltr";
        card.setAttribute("role", "status");

        const header = el("div", "row");
        header.append(el("span", "title", snapshot.title || t("playlist_label")));
        const closeBtn = el("button", "close", "×");
        closeBtn.type = "button";
        closeBtn.setAttribute("aria-label", t("popup_dismissNotice"));
        closeBtn.addEventListener("click", stop);
        header.append(closeBtn);
        card.append(header);

        const tabs = el("div", "tabs");
        for (const candidate of ["all", "remaining"] as const) {
            const count = snapshot.buckets[candidate].itemCount;
            const btn = el(
                "button",
                "tab",
                t(candidate === "all" ? "playlist_all" : "playlist_remaining", [count]),
            );
            btn.type = "button";
            btn.setAttribute("aria-pressed", String(scope === candidate));
            btn.addEventListener("click", () => {
                scope = candidate;
                render();
            });
            tabs.append(btn);
        }
        card.append(tabs);

        if (snapshot.status === "running") {
            const done = Math.min(
                snapshot.counts.discovered,
                snapshot.counts.estimated + snapshot.counts.skipped,
            );
            card.append(
                el("div", "note", t("playlist_estimating", [done, snapshot.counts.discovered])),
            );
        }

        if (scope === "remaining" && bucket.itemCount === 0) {
            card.append(el("div", "note", t("playlist_allWatched")));
        } else if (bucket.estimate) {
            const tiers = el("div", "tiers");
            for (const format of selectHoverPreviewFormats(bucket.estimate)) {
                const item = el("div", "tier");
                const value = el("span", "val", formatDisplaySizes(format).primary);
                value.dir = "ltr";
                item.append(el("span", "label", tierLabel(format.resolution)), value);
                tiers.append(item);
            }
            card.append(tiers);
        }

        if (snapshot.status === "paused_rate_limited") {
            const notice = el("div", "row");
            notice.append(el("span", "note", t("playlist_rateLimited")));
            const resumeBtn = el("button", "btn", t("playlist_resume"));
            resumeBtn.type = "button";
            resumeBtn.addEventListener("click", () => startObserve(activeUrl, false, "resume"));
            notice.append(resumeBtn);
            card.append(notice);
        }

        root.replaceChildren(style, card);
    };

    const startObserve = (url: string, isInitialLoad: boolean, intent?: "poll" | "resume") => {
        activeAbort?.abort();
        const controller = new AbortController();
        activeAbort = controller;

        void observePlaylistEstimate(
            url,
            (snapshot) => {
                latestSnapshot = snapshot;
                render();
            },
            {
                signal: controller.signal,
                html: scrapeYoutubeInitialData(isInitialLoad),
                ...(intent !== undefined && { intent }),
            },
        ).catch((err) => {
            if (controller.signal.aborted || isExpectedMediaEstimateError(err)) return;
            console.error("[content] Playlist estimate failed", err);
        });
    };

    return {
        onNavigate: (url, isInitialLoad = false) => {
            stop();
            const parsed = parsePlatformUrl(url);
            if (parsed?.kind !== "playlist") return;
            activeUrl = url;
            scope = "all";
            startObserve(url, isInitialLoad);
        },
        dispose: stop,
    };
}
