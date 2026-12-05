import type { ExcludedSite, SettingsMap } from "@app-types/types";
import CONFIG from "@lib/constants";
import { parse } from "tldts-icann";

export type TrackingPolicy = Pick<SettingsMap, "trackingEnabled" | "excludedSites">;

export type TrackingDecision =
    | { status: "track" }
    | { status: "paused" }
    | { status: "excluded"; rule: ExcludedSite };

export const DEFAULT_TRACKING_POLICY: TrackingPolicy = {
    trackingEnabled: CONFIG.DEFAULT_TRACKING_ENABLED,
    excludedSites: [],
};

function isCanonicalExcludedSite(value: string): value is ExcludedSite {
    return value.length > 0;
}

function toExcludedSite(canonical: string): ExcludedSite | undefined {
    return isCanonicalExcludedSite(canonical) ? canonical : undefined;
}

function stripTrailingDot(value: string): string {
    return value.endsWith(".") ? value.slice(0, -1) : value;
}

export function parseExcludedSite(raw: string): ExcludedSite | undefined {
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed || /\s/.test(trimmed)) return undefined;

    let candidate = trimmed;
    if (trimmed.includes("://")) {
        try {
            const url = new URL(trimmed);
            if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
            candidate = url.hostname;
        } catch {
            return undefined;
        }
    } else {
        if (trimmed.includes("/")) return undefined;
        if (trimmed.startsWith("*.")) candidate = trimmed.slice(2);
    }

    const parsed = parse(candidate, { allowPrivateDomains: true });
    if (!parsed.hostname || parsed.hostname.startsWith(".") || !parsed.domain || parsed.isIp) {
        return undefined;
    }

    return toExcludedSite(parsed.hostname);
}

export function sanitizeExcludedSites(raw: unknown): ExcludedSite[] {
    if (!Array.isArray(raw)) return [];

    const seen = new Set<ExcludedSite>();
    const sanitized: ExcludedSite[] = [];

    for (const item of raw) {
        if (typeof item !== "string") continue;
        const parsed = parseExcludedSite(item);
        if (!parsed || seen.has(parsed)) continue;
        seen.add(parsed);
        sanitized.push(parsed);
        if (sanitized.length >= CONFIG.MAX_EXCLUDED_SITES) break;
    }

    return sanitized;
}

export function matchesExcludedSite(hostname: string, rule: ExcludedSite): boolean {
    const normalized = stripTrailingDot(hostname.trim().toLowerCase());
    return normalized === rule || normalized.endsWith(`.${rule}`);
}

function extractHostname(urlOrOrigin: string): string | undefined {
    const trimmed = urlOrOrigin.trim();
    if (!trimmed) return undefined;

    try {
        const parsed = new URL(trimmed.includes("://") ? trimmed : `http://${trimmed}`);
        return stripTrailingDot(parsed.hostname.toLowerCase()) || undefined;
    } catch {
        return undefined;
    }
}

export function evaluateTrackingPolicy(
    policy: TrackingPolicy,
    urlOrOrigin: string,
): TrackingDecision {
    if (!policy.trackingEnabled) {
        return { status: "paused" };
    }

    const hostname = extractHostname(urlOrOrigin);
    if (!hostname) {
        return { status: "track" };
    }

    for (const rule of policy.excludedSites) {
        if (matchesExcludedSite(hostname, rule)) {
            return { status: "excluded", rule };
        }
    }

    return { status: "track" };
}

export function getSuggestedExclusionRule(url: string | undefined): ExcludedSite | undefined {
    if (!url) return undefined;

    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return undefined;
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;

    const hostname = stripTrailingDot(parsed.hostname.toLowerCase());
    const suggested =
        hostname.startsWith("www.") && hostname.slice(4).includes(".")
            ? hostname.slice(4)
            : hostname;

    return parseExcludedSite(suggested);
}
