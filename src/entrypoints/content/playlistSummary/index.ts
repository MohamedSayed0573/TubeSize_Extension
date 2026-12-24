import {
    PLAYLIST_PROGRESS_POLL_MS,
    requestPlaylistEstimate,
    requestPlaylistProgress,
} from "@shared/domain/mediaEstimateClient";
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

    /** Shows how far the estimate is until the returned function is called. */
    const followProgress = (url: string) => {
        let isFollowing = true;
        const poll = async () => {
            const progress = await requestPlaylistProgress(url).catch(() => null);
            if (!isFollowing || !progress) return;
            viewState = { phase: "loading", progress };
            render();
        };
        const timer = setInterval(() => void poll(), PLAYLIST_PROGRESS_POLL_MS);
        return () => {
            isFollowing = false;
            clearInterval(timer);
        };
    };

    const run = async (intent: "peek" | "start") => {
        if (!activeUrl) return;
        activeAbort?.abort();
        const ctrl = (activeAbort = new AbortController());
        if (intent === "start") {
            viewState = { phase: "loading" };
            render();
        }
        // A peek joins a run that is already going, so it can have progress to show too.
        const stopFollowing = followProgress(activeUrl);
        ctrl.signal.addEventListener("abort", stopFollowing);
        try {
            const result = await requestPlaylistEstimate(activeUrl, { intent }).finally(
                stopFollowing,
            );
            if (ctrl.signal.aborted) return;
            if (result) {
                viewState = { phase: "ready", estimate: result };
                render();
            } else if (viewState.phase === "loading") {
                viewState = { phase: "idle" };
                render();
            }
        } catch (err) {
            if (ctrl.signal.aborted) return;
            if (viewState.phase === "loading") {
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
