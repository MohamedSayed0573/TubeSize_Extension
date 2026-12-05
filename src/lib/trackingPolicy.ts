import CONFIG from "@lib/constants";
import { storage } from "@wxt-dev/storage";
import { parse } from "tldts-icann";

export type TrackingPolicy = {
    trackingEnabled: boolean;
    excludedSites: string[];
};

export const DEFAULT_TRACKING_POLICY: TrackingPolicy = {
    trackingEnabled: CONFIG.DEFAULT_TRACKING_ENABLED,
    excludedSites: [],
};

const trackingEnabledItem = storage.defineItem<boolean>("sync:trackingEnabled", {
    fallback: CONFIG.DEFAULT_TRACKING_ENABLED,
});

const excludedSitesItem = storage.defineItem<string[]>("sync:excludedSites", {
    fallback: [],
});

const TRACKING_POLICY_ITEMS = [trackingEnabledItem, excludedSitesItem] as const;

function stripTrailingDot(value: string): string {
    return value.endsWith(".") ? value.slice(0, -1) : value;
}

function parseHttpHostname(url: string): string | undefined {
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
        return stripTrailingDot(parsed.hostname.toLowerCase()) || undefined;
    } catch {
        return undefined;
    }
}

export function parseExcludedSite(raw: string): string | undefined {
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed || /\s/.test(trimmed)) return undefined;

    let candidate = trimmed;
    if (trimmed.includes("://")) {
        const hostname = parseHttpHostname(trimmed);
        if (!hostname) return undefined;
        candidate = hostname;
    } else {
        if (trimmed.includes("/")) return undefined;
        if (trimmed.startsWith("*.")) candidate = trimmed.slice(2);
    }

    const parsed = parse(candidate, { allowPrivateDomains: true });
    if (!parsed.hostname || parsed.hostname.startsWith(".") || !parsed.domain || parsed.isIp) {
        return undefined;
    }

    return parsed.hostname;
}

export function sanitizeExcludedSites(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];

    const seen = new Set<string>();
    const sanitized: string[] = [];

    for (const item of raw) {
        if (typeof item !== "string") continue;
        const parsed = parseExcludedSite(item);
        if (!parsed || seen.has(parsed)) continue;
        seen.add(parsed);
        sanitized.push(parsed);
    }

    return sanitized;
}

export async function getTrackingPolicy(): Promise<TrackingPolicy> {
    const [trackingEnabled, rawExcludedSites] = await Promise.all([
        trackingEnabledItem.getValue(),
        excludedSitesItem.getValue(),
    ]);

    return {
        trackingEnabled,
        excludedSites: sanitizeExcludedSites(rawExcludedSites),
    };
}

export async function saveTrackingPolicy(patch: Partial<TrackingPolicy>): Promise<void> {
    const updates: Promise<void>[] = [];

    if (patch.trackingEnabled !== undefined) {
        updates.push(trackingEnabledItem.setValue(patch.trackingEnabled));
    }
    if (patch.excludedSites !== undefined) {
        updates.push(excludedSitesItem.setValue(sanitizeExcludedSites(patch.excludedSites)));
    }

    await Promise.all(updates);
}

export function watchTrackingPolicy(onChange: (policy: TrackingPolicy) => void): () => void {
    let active = true;
    let version = 0;

    const notify = () => {
        if (!active) return;
        const currentVersion = ++version;
        void (async () => {
            try {
                const policy = await getTrackingPolicy();
                if (!active || currentVersion !== version) return;
                onChange(policy);
            } catch (err) {
                console.error("Failed to read updated tracking policy", err);
            }
        })();
    };

    const unwatchers = TRACKING_POLICY_ITEMS.map((item) => item.watch(notify));

    return () => {
        active = false;
        for (const unwatch of unwatchers) {
            unwatch();
        }
    };
}

export function matchesExcludedSite(hostname: string, rule: string): boolean {
    const normalized = stripTrailingDot(hostname.trim().toLowerCase());
    return normalized === rule || normalized.endsWith(`.${rule}`);
}

export function findMatchingExclusion(
    urlOrOrigin: string | undefined,
    excludedSites: readonly string[],
): string | undefined {
    const trimmed = urlOrOrigin?.trim();
    if (!trimmed || excludedSites.length === 0) return undefined;

    const hostname = trimmed.includes("://")
        ? parseHttpHostname(trimmed)
        : parseHttpHostname(`http://${trimmed}`);
    if (!hostname) return undefined;

    return excludedSites.find((rule) => matchesExcludedSite(hostname, rule));
}

export function isUrlTracked(policy: TrackingPolicy, urlOrOrigin: string): boolean {
    return policy.trackingEnabled && !findMatchingExclusion(urlOrOrigin, policy.excludedSites);
}

export function getSuggestedExclusionRule(url: string | undefined): string | undefined {
    if (!url) return undefined;

    const hostname = parseHttpHostname(url);
    if (!hostname) return undefined;

    const suggested =
        hostname.startsWith("www.") && hostname.slice(4).includes(".")
            ? hostname.slice(4)
            : hostname;

    return parseExcludedSite(suggested);
}
