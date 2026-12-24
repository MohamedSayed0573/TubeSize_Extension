import type { MediaEstimate } from "@app-types/platforms.types";
import { selectHoverPreviewFormats } from "@shared/domain/mediaEstimate";
import { requestMediaEstimate } from "@shared/domain/mediaEstimateClient";
import {
    getMediaEstimateErrorCode,
    MEDIA_ESTIMATE_ERROR_TITLE_KEYS,
    type MediaEstimateErrorCode,
} from "@shared/domain/mediaEstimateError";
import { getMediaCache } from "@shared/extension/mediaCache";
import { getSettings } from "@shared/extension/settings";
import { formatDisplaySizes } from "@shared/utils/format";

import { t } from "@/i18n/t";

import {
    createHoverCooldownGuard,
    NEGATIVE_CACHE_TTL_MS,
    RATE_LIMIT_COOLDOWN_MS,
} from "./hoverCooldown";
import {
    type HoverStripTier,
    type HoverStripView,
    renderHoverStrip,
    unmountHoverStrip,
    YOUTUBE_HEADER_CLEARANCE_PX,
} from "./hoverStrip";
import {
    getCardAnchorRect,
    isPointerInsideCardHoverZone,
    isYoutubePreviewOverlay,
    resolveYoutubeCardTarget,
    type YoutubeCardTarget,
} from "./youtubeCardTarget";

export const HOVER_DELAY_MS = 800;
export { NEGATIVE_CACHE_TTL_MS, RATE_LIMIT_COOLDOWN_MS };

export type ThumbnailHoverController = {
    dismiss: () => void;
    dispose: () => void;
};

type HoverState =
    | { phase: "idle" }
    | {
          phase: "waiting";
          target: YoutubeCardTarget;
          timerId: ReturnType<typeof setTimeout> | null;
          token: number;
      }
    | { phase: "loading"; target: YoutubeCardTarget; requestId: number; request: AbortController }
    | { phase: "visible"; target: YoutubeCardTarget };

function getAnchorRect(target: YoutubeCardTarget): DOMRect | null {
    return getCardAnchorRect(target, YOUTUBE_HEADER_CLEARANCE_PX);
}

function formatTierLabel(resolution: number): string {
    if (resolution === 4320) return "8K";
    if (resolution === 2160) return "4K";
    return resolution > 0 ? `${resolution}p` : t("common_video");
}

function buildReadyView(estimate: MediaEstimate): HoverStripView | null {
    const formats = selectHoverPreviewFormats(estimate);
    if (formats.length === 0) return null;

    const tiers: HoverStripTier[] = formats.map((format) => ({
        label: formatTierLabel(format.resolution),
        value: formatDisplaySizes(format).primary,
    }));

    return {
        kind: "ready",
        isLive: estimate.contentType === "live",
        tiers,
    };
}

export function createThumbnailHoverController(): ThumbnailHoverController {
    let state: HoverState = { phase: "idle" };
    let nextToken = 0;
    let disposed = false;
    const cooldownGuard = createHoverCooldownGuard();
    const listenerController = new AbortController();

    const resetToIdle = (shouldUnmount: boolean) => {
        nextToken += 1;
        if (state.phase === "waiting" && state.timerId !== null) {
            clearTimeout(state.timerId);
        }
        if (state.phase === "loading") state.request.abort();
        state = { phase: "idle" };
        if (shouldUnmount) {
            unmountHoverStrip();
        }
    };

    const dismiss = () => {
        resetToIdle(true);
    };

    const isWaitingToken = (token: number): boolean =>
        state.phase === "waiting" && state.token === token;

    const isLoadingRequest = (requestId: number): boolean =>
        state.phase === "loading" && state.requestId === requestId;

    const showErrorNote = (
        target: YoutubeCardTarget,
        code: MediaEstimateErrorCode,
        rect: DOMRect | null,
    ) => {
        if (!disposed && rect) {
            renderHoverStrip(
                { kind: "note", text: t(MEDIA_ESTIMATE_ERROR_TITLE_KEYS[code]) },
                rect,
            );
            state = { phase: "visible", target };
            return;
        }
        resetToIdle(true);
    };

    const handleHoverReady = async (target: YoutubeCardTarget, token: number) => {
        if (!isWaitingToken(token)) return;
        state = { phase: "waiting", target, timerId: null, token };

        let hoverPreviewEnabled = false;
        try {
            ({ hoverPreviewEnabled } = await getSettings());
        } catch (err) {
            console.error("[content] Failed to load hover preview settings", err);
            if (isWaitingToken(token)) resetToIdle(false);
            return;
        }

        if (disposed || !hoverPreviewEnabled || !isWaitingToken(token) || !getAnchorRect(target)) {
            if (isWaitingToken(token)) resetToIdle(false);
            return;
        }

        let cached: MediaEstimate | null = null;
        try {
            cached = await getMediaCache("youtube", target.mediaId);
        } catch (err) {
            console.error("[content] Failed to read hover preview cache", err);
        }

        const initialAnchorRect = getAnchorRect(target);
        if (disposed || !isWaitingToken(token) || !initialAnchorRect) {
            if (isWaitingToken(token)) resetToIdle(false);
            return;
        }

        if (cached) {
            const view = buildReadyView(cached);
            if (!view) {
                resetToIdle(false);
                return;
            }
            renderHoverStrip(view, initialAnchorRect);
            state = { phase: "visible", target };
            return;
        }

        const guardErrorCode = cooldownGuard.getBlockedError(target.mediaId);
        if (guardErrorCode) {
            showErrorNote(target, guardErrorCode, initialAnchorRect);
            return;
        }

        const requestId = ++nextToken;
        const request = new AbortController();
        state = { phase: "loading", target, requestId, request };
        renderHoverStrip({ kind: "loading" }, initialAnchorRect);

        try {
            const estimate = await requestMediaEstimate(target.url, {
                isFromPopup: false,
                signal: request.signal,
            });
            if (disposed || !isLoadingRequest(requestId)) return;
            const anchorRect = getAnchorRect(target);
            if (!anchorRect) {
                resetToIdle(true);
                return;
            }

            const view = buildReadyView(estimate);
            if (!view) {
                resetToIdle(true);
                return;
            }

            renderHoverStrip(view, anchorRect);
            state = { phase: "visible", target };
        } catch (err) {
            const code = getMediaEstimateErrorCode(err);
            if (!cooldownGuard.recordError(target.mediaId, code)) {
                if (isLoadingRequest(requestId)) resetToIdle(true);
                return;
            }
            if (isLoadingRequest(requestId)) {
                showErrorNote(target, code, getAnchorRect(target));
            }
        }
    };

    const handlePointerOver = (event: PointerEvent) => {
        if (disposed) return;

        const target = resolveYoutubeCardTarget(event.target);
        if (!target) return;

        if (
            state.phase !== "idle" &&
            state.target.mediaId === target.mediaId &&
            state.target.cardEl === target.cardEl
        ) {
            if (!state.target.titleEl && target.titleEl) {
                state.target = target;
            }
            return;
        }

        resetToIdle(true);
        const token = ++nextToken;
        const timerId = setTimeout(() => {
            void handleHoverReady(target, token);
        }, HOVER_DELAY_MS);
        state = { phase: "waiting", target, timerId, token };
    };

    const handlePointerOut = (event: PointerEvent) => {
        if (state.phase === "idle") return;

        const { relatedTarget, clientX, clientY } = event;
        if (relatedTarget === null) {
            dismiss();
            return;
        }

        const relatedCard = resolveYoutubeCardTarget(relatedTarget);
        if (
            relatedCard &&
            relatedCard.cardEl === state.target.cardEl &&
            relatedCard.mediaId === state.target.mediaId
        ) {
            return;
        }

        if (isYoutubePreviewOverlay(relatedTarget)) {
            return;
        }

        if (
            relatedTarget instanceof Node &&
            state.target.cardEl.contains(relatedTarget) &&
            isPointerInsideCardHoverZone(state.target, clientX, clientY)
        ) {
            return;
        }

        dismiss();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
            dismiss();
        }
    };

    const { signal } = listenerController;
    document.addEventListener("pointerover", handlePointerOver, { signal });
    document.addEventListener("pointerout", handlePointerOut, { signal });
    window.addEventListener("scroll", dismiss, { capture: true, passive: true, signal });
    window.addEventListener("wheel", dismiss, { passive: true, signal });
    window.addEventListener("pointerdown", dismiss, { capture: true, signal });
    window.addEventListener("keydown", handleKeyDown, { signal });
    window.addEventListener("blur", dismiss, { signal });
    document.addEventListener("visibilitychange", dismiss, { signal });

    const dispose = () => {
        if (disposed) return;
        disposed = true;
        listenerController.abort();
        dismiss();
    };

    return { dismiss, dispose };
}
