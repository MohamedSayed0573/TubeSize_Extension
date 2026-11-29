import type { MediaEstimate } from "@app-types/platforms.types";
import type { SettingsMap } from "@app-types/types";
import CONFIG from "@lib/constants";
import { formatDisplaySizes } from "@lib/format";
import { getMediaCache } from "@lib/mediaCache";
import { requestMediaEstimate, selectHoverPreviewFormats } from "@lib/mediaEstimate";
import {
    getMediaEstimateErrorCode,
    HOVER_PREVIEW_VISIBLE_ERROR_CODES,
    MEDIA_ESTIMATE_ERROR_TITLE_KEYS,
    type MediaEstimateErrorCode,
} from "@lib/mediaEstimateError";
import { getSettings, watchSettings } from "@lib/settings";

import { t } from "@/i18n/t";

import {
    type HoverStripTier,
    type HoverStripView,
    renderHoverStrip,
    unmountHoverStrip,
    YOUTUBE_HEADER_CLEARANCE_PX,
} from "./hoverStrip";
import {
    isPointerInsideCardHoverZone,
    isYoutubePreviewOverlay,
    resolveYoutubeCardTarget,
    type YoutubeCardTarget,
} from "./youtubeCardTarget";

export const HOVER_DELAY_MS = 800;
export const NEGATIVE_CACHE_TTL_MS = 5 * 60_000;
export const NEGATIVE_CACHE_MAX_ENTRIES = 100;
export const RATE_LIMIT_COOLDOWN_MS = 5 * 60_000;

export type ThumbnailHoverController = {
    dismiss: () => void;
    dispose: () => void;
};

export type ThumbnailHoverDeps = {
    hoverDelayMs?: number;
    getSettings?: typeof getSettings;
    watchSettings?: typeof watchSettings;
    getMediaCache?: typeof getMediaCache;
    requestMediaEstimate?: typeof requestMediaEstimate;
    renderStrip?: typeof renderHoverStrip;
    unmountStrip?: typeof unmountHoverStrip;
    now?: () => number;
    setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
    clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
};

type HoverState =
    | { phase: "idle" }
    | {
          phase: "waiting";
          target: YoutubeCardTarget;
          timerId: ReturnType<typeof setTimeout> | null;
          token: number;
      }
    | { phase: "loading"; target: YoutubeCardTarget; requestId: number }
    | { phase: "visible"; target: YoutubeCardTarget };

type NegativeCacheEntry = {
    code: MediaEstimateErrorCode;
    expiresAt: number;
};

function hasVisibleRect(rect: DOMRect): boolean {
    return rect.width > 0 && rect.height > 0;
}

function getAnchorRect(target: YoutubeCardTarget): DOMRect | null {
    if (target.thumbEl.isConnected) {
        const thumbRect = target.thumbEl.getBoundingClientRect();
        if (hasVisibleRect(thumbRect)) {
            if (thumbRect.bottom <= YOUTUBE_HEADER_CLEARANCE_PX && target.titleEl?.isConnected) {
                const titleRect = target.titleEl.getBoundingClientRect();
                if (hasVisibleRect(titleRect) && titleRect.bottom > YOUTUBE_HEADER_CLEARANCE_PX) {
                    return titleRect;
                }
            }
            return thumbRect;
        }
    }

    if (target.titleEl?.isConnected) {
        const titleRect = target.titleEl.getBoundingClientRect();
        if (hasVisibleRect(titleRect)) return titleRect;
    }

    return null;
}

function formatTierLabel(resolution: number): string {
    if (resolution === 4320) return "8K";
    if (resolution === 2160) return "4K";
    return resolution > 0 ? `${resolution}p` : t("common_video");
}

function buildReadyView(estimate: MediaEstimate, includeAudio: boolean): HoverStripView | null {
    const formats = selectHoverPreviewFormats(estimate, { includeAudio });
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

export function createThumbnailHoverController(
    customDeps?: ThumbnailHoverDeps,
): ThumbnailHoverController {
    const hoverDelayMs = customDeps?.hoverDelayMs ?? HOVER_DELAY_MS;
    const readSettings = customDeps?.getSettings ?? getSettings;
    const subscribeSettings = customDeps?.watchSettings ?? watchSettings;
    const readMediaCache = customDeps?.getMediaCache ?? getMediaCache;
    const fetchEstimate = customDeps?.requestMediaEstimate ?? requestMediaEstimate;
    const renderStrip = customDeps?.renderStrip ?? renderHoverStrip;
    const unmountStrip = customDeps?.unmountStrip ?? unmountHoverStrip;
    const now = customDeps?.now ?? Date.now;
    const setTimer = customDeps?.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    const clearTimer = customDeps?.clearTimer ?? ((id) => clearTimeout(id));

    let state: HoverState = { phase: "idle" };
    let nextToken = 0;
    let disposed = false;
    let enabled: boolean = CONFIG.DEFAULT_HOVER_PREVIEW_ENABLED;
    let includeAudio: boolean = CONFIG.DEFAULT_INCLUDE_AUDIO;
    let settingsSyncedByWatch = false;
    let rateLimitedUntil = 0;
    const negativeCache = new Map<string, NegativeCacheEntry>();
    const listenerController = new AbortController();

    const resetToIdle = (shouldUnmount: boolean) => {
        nextToken += 1;
        if (state.phase === "waiting" && state.timerId !== null) {
            clearTimer(state.timerId);
        }
        state = { phase: "idle" };
        if (shouldUnmount) {
            unmountStrip();
        }
    };

    const dismiss = () => {
        resetToIdle(true);
    };

    const applySettings = (settings: Pick<SettingsMap, "hoverPreviewEnabled" | "includeAudio">) => {
        enabled = settings.hoverPreviewEnabled;
        includeAudio = settings.includeAudio;
        if (!enabled) {
            dismiss();
        }
    };

    const unwatchSettings = subscribeSettings((settings) => {
        if (disposed) return;
        settingsSyncedByWatch = true;
        applySettings(settings);
    });

    const settingsReady = (async () => {
        try {
            const settings = await readSettings();
            if (disposed || settingsSyncedByWatch) return;
            applySettings(settings);
        } catch (err) {
            console.error("[content] Failed to load hover preview settings", err);
        }
    })();

    const isWaitingToken = (token: number): boolean =>
        state.phase === "waiting" && state.token === token;

    const isLoadingRequest = (requestId: number): boolean =>
        state.phase === "loading" && state.requestId === requestId;

    const readNegativeCache = (mediaId: string): MediaEstimateErrorCode | null => {
        const entry = negativeCache.get(mediaId);
        if (!entry) return null;
        if (entry.expiresAt <= now()) {
            negativeCache.delete(mediaId);
            return null;
        }
        return entry.code;
    };

    const writeNegativeCache = (mediaId: string, code: MediaEstimateErrorCode) => {
        negativeCache.delete(mediaId);
        negativeCache.set(mediaId, {
            code,
            expiresAt: now() + NEGATIVE_CACHE_TTL_MS,
        });
        while (negativeCache.size > NEGATIVE_CACHE_MAX_ENTRIES) {
            const oldestKey = negativeCache.keys().next().value;
            if (oldestKey === undefined) break;
            negativeCache.delete(oldestKey);
        }
    };

    const handleHoverReady = async (target: YoutubeCardTarget, token: number) => {
        if (!isWaitingToken(token)) return;
        state = { phase: "waiting", target, timerId: null, token };

        await settingsReady;
        if (disposed || !enabled || !isWaitingToken(token) || !getAnchorRect(target)) {
            if (isWaitingToken(token)) resetToIdle(false);
            return;
        }

        let cached: MediaEstimate | null = null;
        try {
            cached = await readMediaCache("youtube", target.mediaId);
        } catch (err) {
            console.error("[content] Failed to read hover preview cache", err);
        }

        const initialAnchorRect = getAnchorRect(target);
        if (disposed || !enabled || !isWaitingToken(token) || !initialAnchorRect) {
            if (isWaitingToken(token)) resetToIdle(false);
            return;
        }

        if (cached) {
            const view = buildReadyView(cached, includeAudio);
            if (!view) {
                resetToIdle(false);
                return;
            }
            renderStrip(view, initialAnchorRect);
            state = { phase: "visible", target };
            return;
        }

        const cachedErrorCode = readNegativeCache(target.mediaId);
        if (cachedErrorCode) {
            renderStrip(
                { kind: "note", text: t(MEDIA_ESTIMATE_ERROR_TITLE_KEYS[cachedErrorCode]) },
                initialAnchorRect,
            );
            state = { phase: "visible", target };
            return;
        }

        if (rateLimitedUntil > now()) {
            resetToIdle(false);
            return;
        }

        const requestId = ++nextToken;
        state = { phase: "loading", target, requestId };
        renderStrip({ kind: "loading" }, initialAnchorRect);

        try {
            const estimate = await fetchEstimate(target.url, { isFromPopup: false });
            if (disposed || !enabled || !isLoadingRequest(requestId)) return;
            const anchorRect = getAnchorRect(target);
            if (!anchorRect) {
                resetToIdle(true);
                return;
            }

            const view = buildReadyView(estimate, includeAudio);
            if (!view) {
                resetToIdle(true);
                return;
            }

            renderStrip(view, anchorRect);
            state = { phase: "visible", target };
        } catch (err) {
            const code = getMediaEstimateErrorCode(err);

            if (code === "rate_limited") {
                rateLimitedUntil = now() + RATE_LIMIT_COOLDOWN_MS;
                if (isLoadingRequest(requestId)) {
                    resetToIdle(true);
                }
                return;
            }

            if (HOVER_PREVIEW_VISIBLE_ERROR_CODES.has(code)) {
                writeNegativeCache(target.mediaId, code);
                if (isLoadingRequest(requestId)) {
                    const anchorRect = getAnchorRect(target);
                    if (!disposed && enabled && anchorRect) {
                        renderStrip(
                            { kind: "note", text: t(MEDIA_ESTIMATE_ERROR_TITLE_KEYS[code]) },
                            anchorRect,
                        );
                        state = { phase: "visible", target };
                    } else {
                        resetToIdle(true);
                    }
                }
                return;
            }

            if (isLoadingRequest(requestId)) {
                resetToIdle(true);
            }
        }
    };

    const handlePointerOver = (event: PointerEvent) => {
        if (disposed || !enabled) return;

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
        const timerId = setTimer(() => {
            void handleHoverReady(target, token);
        }, hoverDelayMs);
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
        unwatchSettings();
        dismiss();
    };

    return { dismiss, dispose };
}
