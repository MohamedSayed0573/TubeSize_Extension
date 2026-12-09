import {
    HOVER_PREVIEW_VISIBLE_ERROR_CODES,
    type MediaEstimateErrorCode,
} from "@shared/domain/mediaEstimateError";

export const NEGATIVE_CACHE_TTL_MS = 5 * 60_000;
export const RATE_LIMIT_COOLDOWN_MS = 5 * 60_000;

type NegativeCacheEntry = {
    code: MediaEstimateErrorCode;
    expiresAt: number;
};

export type HoverCooldownGuard = {
    getBlockedError(mediaId: string, now?: number): MediaEstimateErrorCode | null;
    recordError(mediaId: string, code: MediaEstimateErrorCode, now?: number): boolean;
};

export function createHoverCooldownGuard(): HoverCooldownGuard {
    let rateLimitedUntil = 0;
    const negativeCache = new Map<string, NegativeCacheEntry>();

    const readNegativeCache = (mediaId: string, now: number): MediaEstimateErrorCode | null => {
        const entry = negativeCache.get(mediaId);
        if (!entry) return null;
        if (entry.expiresAt <= now) {
            negativeCache.delete(mediaId);
            return null;
        }
        return entry.code;
    };

    return {
        getBlockedError(mediaId: string, now = Date.now()): MediaEstimateErrorCode | null {
            return (
                readNegativeCache(mediaId, now) ?? (rateLimitedUntil > now ? "rate_limited" : null)
            );
        },

        recordError(mediaId: string, code: MediaEstimateErrorCode, now = Date.now()): boolean {
            if (code === "rate_limited") {
                rateLimitedUntil = now + RATE_LIMIT_COOLDOWN_MS;
                return true;
            }
            if (HOVER_PREVIEW_VISIBLE_ERROR_CODES.has(code)) {
                negativeCache.set(mediaId, {
                    code,
                    expiresAt: now + NEGATIVE_CACHE_TTL_MS,
                });
                return true;
            }
            return false;
        },
    };
}
