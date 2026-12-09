import { describe, expect, test } from "bun:test";

import {
    createHoverCooldownGuard,
    NEGATIVE_CACHE_TTL_MS,
    RATE_LIMIT_COOLDOWN_MS,
} from "@/entrypoints/content/hoverPreview/hoverCooldown";

describe("createHoverCooldownGuard", () => {
    test("caches visible restriction errors per mediaId until TTL expires", () => {
        const guard = createHoverCooldownGuard();
        expect(guard.recordError("vidA", "members_only", 1_000)).toBe(true);
        expect(guard.getBlockedError("vidA", 1_000 + NEGATIVE_CACHE_TTL_MS - 1)).toBe(
            "members_only",
        );
        expect(guard.getBlockedError("vidB", 1_000)).toBeNull();
        expect(guard.getBlockedError("vidA", 1_000 + NEGATIVE_CACHE_TTL_MS)).toBeNull();
    });

    test("applies global rate-limit cooldown while preferring per-video cached errors", () => {
        const guard = createHoverCooldownGuard();
        expect(guard.recordError("vidA", "geo_blocked", 1_000)).toBe(true);
        expect(guard.recordError("vidB", "rate_limited", 2_000)).toBe(true);

        expect(guard.getBlockedError("vidA", 2_500)).toBe("geo_blocked");
        expect(guard.getBlockedError("vidC", 2_500)).toBe("rate_limited");
        expect(guard.getBlockedError("vidC", 2_000 + RATE_LIMIT_COOLDOWN_MS)).toBeNull();
    });

    test("ignores non-visible errors without caching them", () => {
        const guard = createHoverCooldownGuard();
        expect(guard.recordError("vidA", "network_error", 1_000)).toBe(false);
        expect(guard.getBlockedError("vidA", 1_000)).toBeNull();
    });
});
