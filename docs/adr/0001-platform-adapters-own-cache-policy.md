---
status: accepted
---

# Platform adapters own their media cache policy

Each platform estimator (`youtube.ts`, `twitch.ts`, `kick.ts`) owns its own cache-aside policy (whether to cache, TTL, and read-side adjustments like YouTube's `isShorts` flag), while `mediaCache.ts` provides only the shared storage primitive and `estimateMedia.ts` stays a policy-free dispatcher.

## Considered Options

- **Centralize cache-aside in `estimateMedia.ts`**: rejected because caching rules differ by platform and content type (YouTube VOD uses `cacheTTL` + `isShorts` adjustment, YouTube Live uses `LIVE_CACHE_TTL`, Twitch/Kick VOD use `cacheTTL`, Twitch/Kick Live and generic media are uncached). Centralizing cache execution would leak platform-specific rules upward into the dispatcher.
