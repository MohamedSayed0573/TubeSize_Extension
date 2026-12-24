import { requestPlaylistEstimate } from "@shared/domain/mediaEstimateClient";
import {
    getMediaEstimateErrorCode,
    isExpectedMediaEstimateError,
} from "@shared/domain/mediaEstimateError";
import { extractYoutubePlaylistId } from "@shared/domain/platformUrl";

import { onTabMessage } from "@/messaging";

import {
    PLAYLIST_SUMMARY_HOST_ID,
    type PlaylistSummaryViewState,
    renderPlaylistSummary,
    unmountPlaylistSummary,
} from "./playlistSummaryView";
import { findPlaylistAnchor } from "./youtubePlaylistAnchor";

export { unmountPlaylistSummary };

export function createYoutubePlaylistSummaryController() {
    let activeAbort: AbortController | undefined;
    let observer: MutationObserver | undefined;
    let rafId: number | undefined;
    let activeUrl = "";
    let viewState: PlaylistSummaryViewState = { phase: "idle" };

    const syncMount = () => {
        if (rafId !== undefined) return;
        rafId = requestAnimationFrame(() => {
            rafId = undefined;
            const anchor = activeUrl ? findPlaylistAnchor() : null;
            const host = document.querySelector<HTMLDivElement>(`#${PLAYLIST_SUMMARY_HOST_ID}`);
            if (anchor && (!host || host.previousElementSibling !== anchor)) render();
        });
    };

    const stop = () => {
        activeAbort?.abort();
        observer?.disconnect();
        window.removeEventListener("resize", syncMount);
        if (rafId !== undefined) cancelAnimationFrame(rafId);
        activeAbort = observer = rafId = undefined;
        activeUrl = "";
        viewState = { phase: "idle" };
        unmountPlaylistSummary();
    };

    const run = async (intent: "peek" | "start") => {
        if (!activeUrl) return;
        activeAbort?.abort();
        const ctrl = (activeAbort = new AbortController());
        if (intent === "start") {
            viewState = { phase: "loading" };
            render();
        }
        try {
            const result = await requestPlaylistEstimate(activeUrl, { intent });
            if (ctrl.signal.aborted) return;
            if (result) {
                viewState = { phase: "ready", estimate: result };
                render();
            } else if (intent === "start") {
                viewState = { phase: "idle" };
                render();
            }
        } catch (err) {
            if (ctrl.signal.aborted) return;
            if (intent === "start") {
                viewState = { phase: "error", errorCode: getMediaEstimateErrorCode(err) };
                render();
            }
            if (!isExpectedMediaEstimateError(err)) console.error("[content] Playlist failed", err);
        }
    };

    const render = () => {
        const anchor = activeUrl ? findPlaylistAnchor() : null;
        if (!anchor) return;

        renderPlaylistSummary(viewState, {
            anchor,
            onStart: () => void run("start"),
        });
    };

    const stopListening = onTabMessage("playlistEstimateStarted", ({ data }) => {
        if (extractYoutubePlaylistId(activeUrl) === data.playlistId) void run("start");
    });

    return {
        onNavigate: (url: string) => {
            stop();
            if (!extractYoutubePlaylistId(url)) return;
            activeUrl = url;
            if (document.body) {
                observer = new MutationObserver(syncMount);
                observer.observe(document.body, {
                    childList: true,
                    subtree: true,
                    attributes: true,
                    attributeFilter: ["hidden", "page-subtype"],
                });
                window.addEventListener("resize", syncMount, { passive: true });
            }
            render();
            void run("peek");
        },
        dispose: () => {
            stopListening();
            stop();
        },
    };
}
