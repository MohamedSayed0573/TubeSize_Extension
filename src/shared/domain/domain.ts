import type { Origin, SiteKey } from "@app-types/types";
import { typedEntries } from "@shared/utils/utils";
import { getDomain, getDomainWithoutSuffix, getSubdomain } from "tldts-icann";

function capitalize(str: string): string {
    if (str.length === 0) return str;
    return `${str[0]?.toUpperCase() ?? ""}${str.slice(1)}`;
}

interface MultiProductSuite {
    defaultLabel: string;
    products: Record<string, string>;
}

const MULTI_PRODUCT_SUITES: Record<string, MultiProductSuite> = {
    google: {
        defaultLabel: "Google",
        products: {
            accounts: "Google Account",
            ads: "Google Ads",
            analytics: "Google Analytics",
            books: "Google Books",
            calendar: "Google Calendar",
            chat: "Google Chat",
            classroom: "Google Classroom",
            cloud: "Google Cloud",
            contacts: "Google Contacts",
            docs: "Google Docs",
            drive: "Google Drive",
            earth: "Google Earth",
            forms: "Google Forms",
            gemini: "Google Gemini",
            groups: "Google Groups",
            keep: "Google Keep",
            mail: "Gmail",
            maps: "Google Maps",
            meet: "Google Meet",
            news: "Google News",
            notebooklm: "NotebookLM",
            photos: "Google Photos",
            play: "Google Play",
            scholar: "Google Scholar",
            sheets: "Google Sheets",
            sites: "Google Sites",
            slides: "Google Slides",
            store: "Google Store",
            translate: "Google Translate",
            voice: "Google Voice",
            workspace: "Google Workspace",
        },
    },
    microsoft: {
        defaultLabel: "Microsoft",
        products: {
            account: "Microsoft Account",
            azure: "Microsoft Azure",
            copilot: "Microsoft Copilot",
            developer: "Microsoft Developer",
            docs: "Microsoft Docs",
            learn: "Microsoft Learn",
            onedrive: "OneDrive",
            outlook: "Outlook",
            store: "Microsoft Store",
            support: "Microsoft Support",
            teams: "Microsoft Teams",
        },
    },
    live: {
        defaultLabel: "Live",
        products: {
            account: "Microsoft Account",
            calendar: "Outlook Calendar",
            onedrive: "OneDrive",
            outlook: "Outlook",
            people: "Microsoft Contacts",
            teams: "Microsoft Teams",
        },
    },
    office: {
        defaultLabel: "Microsoft Office",
        products: {
            excel: "Microsoft Excel",
            forms: "Microsoft Forms",
            onedrive: "OneDrive",
            onenote: "OneNote",
            outlook: "Outlook",
            powerpoint: "Microsoft PowerPoint",
            teams: "Microsoft Teams",
            word: "Microsoft Word",
        },
    },
    amazon: {
        defaultLabel: "Amazon",
        products: {
            advertising: "Amazon Ads",
            aws: "AWS",
            developer: "Amazon Developer",
            kindle: "Kindle",
            luna: "Amazon Luna",
            music: "Amazon Music",
            pay: "Amazon Pay",
            photos: "Amazon Photos",
            primevideo: "Prime Video",
            read: "Kindle",
            sellercentral: "Amazon Seller Central",
            video: "Prime Video",
        },
    },
    apple: {
        defaultLabel: "Apple",
        products: {
            account: "Apple Account",
            apps: "App Store",
            books: "Apple Books",
            developer: "Apple Developer",
            maps: "Apple Maps",
            music: "Apple Music",
            news: "Apple News",
            podcasts: "Apple Podcasts",
            store: "Apple Store",
            support: "Apple Support",
            tv: "Apple TV+",
        },
    },
    yahoo: {
        defaultLabel: "Yahoo",
        products: {
            finance: "Yahoo Finance",
            mail: "Yahoo Mail",
            news: "Yahoo News",
            shopping: "Yahoo Shopping",
            sports: "Yahoo Sports",
            weather: "Yahoo Weather",
        },
    },
};

function getHostname(value: string) {
    try {
        return new URL(value).hostname.toLowerCase();
    } catch {
        const host = value.toLowerCase();
        return getDomain(host) ? host : undefined;
    }
}

function stripWww(host: string) {
    return host.startsWith("www.") ? host.slice(4) : host;
}

function getOriginDomain(origin: string) {
    return getDomain(origin) ?? origin;
}

function getOriginWithoutSuffix(origin: string) {
    const websiteName = getDomainWithoutSuffix(origin);
    return websiteName ? capitalize(websiteName) : origin;
}

function getSuiteSubdomainMatch(url: string) {
    const hostname = getHostname(url);
    if (!hostname) return;

    const host = stripWww(hostname);
    if (!getSubdomain(host)) return;

    const suite = MULTI_PRODUCT_SUITES[getDomainWithoutSuffix(host) ?? ""];
    if (!suite) return;

    return { host, suite };
}

function getSuiteProduct(host: string) {
    return getSubdomain(host)?.split(".").findLast(Boolean) ?? "";
}

export function isOrigin(value: unknown): value is Origin {
    if (typeof value !== "string" || value.length === 0) return false;
    if (value === "null") return true;
    try {
        return new URL(value).origin === value;
    } catch {
        return false;
    }
}

export function toOrigin(url: string): Origin | undefined {
    try {
        const origin = new URL(url).origin;
        return isOrigin(origin) ? origin : undefined;
    } catch {
        return undefined;
    }
}

export function getSiteKey(url: Origin | string): SiteKey {
    // eslint-disable-next-line typescript/no-unsafe-type-assertion -- branded SiteKey constructor
    return (getSuiteSubdomainMatch(url)?.host ?? getOriginDomain(url)) as SiteKey;
}

export function getSiteLabel(url: Origin | SiteKey | string) {
    const match = getSuiteSubdomainMatch(url);
    if (!match) return getOriginWithoutSuffix(url);

    return match.suite.products[getSuiteProduct(match.host)] ?? match.suite.defaultLabel;
}

export interface SiteUsageTotal {
    site: SiteKey;
    bytes: number;
    origin: Origin;
}

export function sumBySite(origins: Readonly<Record<Origin, number>>): Map<SiteKey, SiteUsageTotal> {
    const totals = new Map<SiteKey, SiteUsageTotal>();

    for (const [origin, bytes] of typedEntries(origins)) {
        const site = getSiteKey(origin);
        const existing = totals.get(site);

        if (existing) existing.bytes += bytes;
        else totals.set(site, { site, bytes, origin });
    }

    return totals;
}
