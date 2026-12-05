import type { ExcludedSite, SettingsMap } from "@app-types/types";
import CONFIG from "@lib/constants";

export type TrackingPolicy = Pick<SettingsMap, "trackingEnabled" | "excludedSites">;

export type TrackingDecision =
    | { status: "track" }
    | { status: "paused" }
    | { status: "excluded"; rule: ExcludedSite };

export const DEFAULT_TRACKING_POLICY: TrackingPolicy = {
    trackingEnabled: CONFIG.DEFAULT_TRACKING_ENABLED,
    excludedSites: [],
};

const STRICT_OCTET_REGEX = /^(?:0|[1-9]\d{0,2})$/;
const STRICT_PREFIX_REGEX = /^(?:0|[1-9]\d?)$/;
const STRICT_PORT_REGEX = /^\d{1,5}$/;
const DNS_LABEL_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const NUMERIC_DOTS_REGEX = /^[0-9.]+$/;
const BRACKETED_IPV6_REGEX = /^\[([^\]]+)\](?::(\d{1,5}))?$/;
const MAX_DNS_HOSTNAME_LENGTH = 253;
const MAX_PORT = 65_535;

function toExcludedSite(canonical: string): ExcludedSite | undefined {
    return isCanonicalExcludedSite(canonical) ? canonical : undefined;
}

function isCanonicalExcludedSite(value: string): value is ExcludedSite {
    return value.length > 0;
}

function stripSingleTrailingDot(value: string): string {
    return value.endsWith(".") ? value.slice(0, -1) : value;
}

function parseIpv4ToUint32(input: string): number | undefined {
    const parts = input.split(".");
    if (parts.length !== 4) return undefined;

    let result = 0;
    for (const part of parts) {
        if (!STRICT_OCTET_REGEX.test(part)) return undefined;
        const octet = Number(part);
        if (octet > 255) return undefined;
        result = ((result << 8) | octet) >>> 0;
    }

    return result;
}

function uint32ToIpv4(ip: number): string {
    return `${(ip >>> 24) & 255}.${(ip >>> 16) & 255}.${(ip >>> 8) & 255}.${ip & 255}`;
}

function ipv4PrefixMask(prefix: number): number {
    return prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
}

function parseIpv4Cidr(
    input: string,
): { network: number; prefix: number; canonical: string } | undefined {
    const slashIndex = input.indexOf("/");
    if (slashIndex === -1 || input.indexOf("/", slashIndex + 1) !== -1) return undefined;

    const ipPart = input.slice(0, slashIndex);
    const prefixPart = input.slice(slashIndex + 1);

    const ip = parseIpv4ToUint32(ipPart);
    if (ip === undefined || !STRICT_PREFIX_REGEX.test(prefixPart)) return undefined;

    const prefix = Number(prefixPart);
    if (prefix < 0 || prefix > 32) return undefined;

    const network = (ip & ipv4PrefixMask(prefix)) >>> 0;
    return {
        network,
        prefix,
        canonical: `${uint32ToIpv4(network)}/${prefix}`,
    };
}

function parseIpv6(input: string): string | undefined {
    const unbracketed = input.startsWith("[") && input.endsWith("]") ? input.slice(1, -1) : input;
    if (!unbracketed || !unbracketed.includes(":") || /[[\]/?#@%\s]/.test(unbracketed)) {
        return undefined;
    }

    try {
        const parsed = new URL(`http://[${unbracketed}]/`);
        if (!parsed.hostname.startsWith("[") || !parsed.hostname.endsWith("]")) {
            return undefined;
        }
        return parsed.hostname.slice(1, -1).toLowerCase();
    } catch {
        return undefined;
    }
}

function isValidDnsHostname(host: string): boolean {
    if (!host || host.length > MAX_DNS_HOSTNAME_LENGTH) return false;
    const labels = host.split(".");
    for (const label of labels) {
        if (!DNS_LABEL_REGEX.test(label)) return false;
    }
    if (labels.length > 1 && /^\d+$/.test(labels[labels.length - 1] ?? "")) {
        return false;
    }
    return true;
}

function parseHostCandidate(hostInput: string, allowWildcard: boolean): string | undefined {
    const hadWildcard = allowWildcard && hostInput.startsWith("*.");
    const withoutWildcard = hadWildcard ? hostInput.slice(2) : hostInput;
    const host = stripSingleTrailingDot(withoutWildcard);
    if (!host) return undefined;

    if (NUMERIC_DOTS_REGEX.test(host)) {
        if (hadWildcard) return undefined;
        return parseIpv4ToUint32(host) !== undefined ? host : undefined;
    }

    return isValidDnsHostname(host) ? host : undefined;
}

function parseUrlExcludedSite(input: string): string | undefined {
    if (!/^https?:\/\//.test(input)) return undefined;

    let parsed: URL;
    try {
        parsed = new URL(input);
    } catch {
        return undefined;
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    if (parsed.hostname.startsWith("[") && parsed.hostname.endsWith("]")) {
        return parseIpv6(parsed.hostname);
    }

    // Validate the raw authority host before WHATWG URL normalization so short/octal IPv4s
    // such as http://1.2.3/ or http://01.2.3.4/ are rejected rather than coerced.
    const afterScheme = input.slice(input.indexOf("://") + 3);
    const authorityEnd = afterScheme.search(/[/?#]/);
    const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
    const hostPort = authority.includes("@")
        ? authority.slice(authority.lastIndexOf("@") + 1)
        : authority;
    const colonIndex = hostPort.indexOf(":");
    const rawHost = stripSingleTrailingDot(
        colonIndex === -1 ? hostPort : hostPort.slice(0, colonIndex),
    );
    if (NUMERIC_DOTS_REGEX.test(rawHost)) {
        return parseIpv4ToUint32(rawHost) !== undefined ? rawHost : undefined;
    }

    const hostname = stripSingleTrailingDot(parsed.hostname.toLowerCase());
    return parseHostCandidate(hostname, false);
}

export function parseExcludedSite(raw: string): ExcludedSite | undefined {
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed || /\s/.test(trimmed)) return undefined;

    if (trimmed.includes("://")) {
        const parsed = parseUrlExcludedSite(trimmed);
        return parsed ? toExcludedSite(parsed) : undefined;
    }

    if (trimmed.includes("/")) {
        const cidr = parseIpv4Cidr(trimmed);
        return cidr ? toExcludedSite(cidr.canonical) : undefined;
    }

    if (trimmed.startsWith("[")) {
        const match = BRACKETED_IPV6_REGEX.exec(trimmed);
        if (!match) return undefined;
        const [, rawIpv6, port] = match;
        if (port !== undefined && Number(port) > MAX_PORT) return undefined;
        const ipv6 = rawIpv6 ? parseIpv6(rawIpv6) : undefined;
        return ipv6 ? toExcludedSite(ipv6) : undefined;
    }

    const firstColon = trimmed.indexOf(":");
    if (firstColon !== -1) {
        const secondColon = trimmed.indexOf(":", firstColon + 1);
        if (secondColon !== -1) {
            const ipv6 = parseIpv6(trimmed);
            return ipv6 ? toExcludedSite(ipv6) : undefined;
        }

        const hostPart = trimmed.slice(0, firstColon);
        const portPart = trimmed.slice(firstColon + 1);
        if (!STRICT_PORT_REGEX.test(portPart) || Number(portPart) > MAX_PORT) return undefined;
        const host = parseHostCandidate(hostPart, false);
        return host ? toExcludedSite(host) : undefined;
    }

    const host = parseHostCandidate(trimmed, true);
    return host ? toExcludedSite(host) : undefined;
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

function normalizeHostnameInput(hostname: string): string {
    const trimmed = hostname.trim().toLowerCase();
    const unbracketed =
        trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
    return stripSingleTrailingDot(unbracketed);
}

export function matchesExcludedSite(hostname: string, rule: ExcludedSite): boolean {
    const normalizedHost = normalizeHostnameInput(hostname);
    if (!normalizedHost) return false;

    if (rule.includes("/")) {
        const cidr = parseIpv4Cidr(rule);
        if (!cidr) return false;
        const hostIp = parseIpv4ToUint32(normalizedHost);
        if (hostIp === undefined) return false;
        return (hostIp & ipv4PrefixMask(cidr.prefix)) >>> 0 === cidr.network;
    }

    if (rule.includes(":")) {
        const hostIpv6 = parseIpv6(normalizedHost);
        return hostIpv6 !== undefined && hostIpv6 === rule;
    }

    if (parseIpv4ToUint32(rule) !== undefined) {
        return normalizedHost === rule;
    }

    return normalizedHost === rule || normalizedHost.endsWith(`.${rule}`);
}

function extractHostname(urlOrOrigin: string): string | undefined {
    const trimmed = urlOrOrigin.trim();
    if (!trimmed) return undefined;

    if (trimmed.includes("://")) {
        try {
            const parsed = new URL(trimmed);
            if (!parsed.hostname) return undefined;
            const normalized = normalizeHostnameInput(parsed.hostname);
            return normalized || undefined;
        } catch {
            return undefined;
        }
    }

    if (trimmed.startsWith("[")) {
        const match = BRACKETED_IPV6_REGEX.exec(trimmed);
        if (!match?.[1]) return undefined;
        return parseIpv6(match[1]);
    }

    const firstColon = trimmed.indexOf(":");
    if (firstColon !== -1) {
        const secondColon = trimmed.indexOf(":", firstColon + 1);
        if (secondColon !== -1) {
            return parseIpv6(trimmed);
        }
        const portPart = trimmed.slice(firstColon + 1);
        if (!STRICT_PORT_REGEX.test(portPart) || Number(portPart) > MAX_PORT) {
            return undefined;
        }
        const normalized = normalizeHostnameInput(trimmed.slice(0, firstColon));
        return normalized || undefined;
    }

    const normalized = normalizeHostnameInput(trimmed);
    return normalized || undefined;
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

    const rawHostname = parsed.hostname.toLowerCase();
    if (rawHostname.startsWith("[") && rawHostname.endsWith("]")) {
        return parseExcludedSite(rawHostname);
    }

    const hostname = stripSingleTrailingDot(rawHostname);
    if (parseIpv4ToUint32(hostname) !== undefined) {
        return parseExcludedSite(hostname);
    }

    const suggested =
        hostname.startsWith("www.") && hostname.slice(4).includes(".")
            ? hostname.slice(4)
            : hostname;

    return parseExcludedSite(suggested);
}
