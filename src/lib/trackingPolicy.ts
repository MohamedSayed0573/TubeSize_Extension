import CONFIG from "@lib/constants";
import { storage } from "@wxt-dev/storage";
import { parse } from "tldts-icann";

export type TrackingPolicy = {
    trackingEnabled: boolean;
    excludedSites: string[];
};

const DEFAULT_TRACKING_POLICY: TrackingPolicy = {
    trackingEnabled: CONFIG.DEFAULT_TRACKING_ENABLED,
    excludedSites: [],
};

const trackingEnabledItem = storage.defineItem<boolean>("sync:trackingEnabled", {
    fallback: CONFIG.DEFAULT_TRACKING_ENABLED,
});

const excludedSitesItem = storage.defineItem<string[]>("sync:excludedSites", {
    fallback: [],
});

function getHttpHostname(url: string): string | undefined {
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
        return parsed.hostname.toLowerCase().replace(/\.$/, "") || undefined;
    } catch {
        return undefined;
    }
}

export function parseExcludedSite(raw: string): string | undefined {
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed || /\s/.test(trimmed)) return undefined;

    const candidate = trimmed.includes("://")
        ? getHttpHostname(trimmed)
        : trimmed.includes("/")
          ? undefined
          : trimmed.replace(/^\*\./, "");
    if (!candidate) return undefined;

    const parsed = parse(candidate, { allowPrivateDomains: true });
    if (!parsed.hostname || parsed.hostname.startsWith(".") || !parsed.domain || parsed.isIp) {
        return undefined;
    }

    return parsed.hostname;
}

function sanitizeExcludedSites(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    for (const item of raw) {
        if (typeof item !== "string") continue;
        const parsed = parseExcludedSite(item);
        if (parsed) seen.add(parsed);
    }
    return [...seen];
}

export async function getTrackingPolicy(): Promise<TrackingPolicy> {
    const [trackingEnabled, rawExcludedSites] = await Promise.all([
        trackingEnabledItem.getValue(),
        excludedSitesItem.getValue(),
    ]);
    return { trackingEnabled, excludedSites: sanitizeExcludedSites(rawExcludedSites) };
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
    const notify = () => {
        void (async () => {
            try {
                const policy = await getTrackingPolicy();
                if (active) onChange(policy);
            } catch (err) {
                console.error("Failed to read updated tracking policy", err);
            }
        })();
    };

    const unwatchEnabled = trackingEnabledItem.watch(notify);
    const unwatchSites = excludedSitesItem.watch(notify);
    return () => {
        active = false;
        unwatchEnabled();
        unwatchSites();
    };
}

export function findMatchingExclusion(
    urlOrOrigin: string | undefined,
    excludedSites: readonly string[],
): string | undefined {
    const trimmed = urlOrOrigin?.trim();
    if (!trimmed || excludedSites.length === 0) return undefined;

    const hostname = getHttpHostname(trimmed.includes("://") ? trimmed : `http://${trimmed}`);
    if (!hostname) return undefined;

    return excludedSites.find((rule) => hostname === rule || hostname.endsWith(`.${rule}`));
}

export function isUrlTracked(policy: TrackingPolicy, urlOrOrigin: string): boolean {
    return policy.trackingEnabled && !findMatchingExclusion(urlOrOrigin, policy.excludedSites);
}

export function getSuggestedExclusionRule(url: string | undefined): string | undefined {
    const hostname = url ? getHttpHostname(url) : undefined;
    if (!hostname) return undefined;
    return parseExcludedSite(hostname.replace(/^www\.(?=.*\.)/, ""));
}

export { DEFAULT_TRACKING_POLICY };
