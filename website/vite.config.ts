import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

const DEFAULT_SITE_URL = "https://tubesize.vercel.app/";
const enEntry = fileURLToPath(new URL("./index.html", import.meta.url));
const arEntry = fileURLToPath(new URL("./ar/index.html", import.meta.url));

function normalizeSiteUrl(raw: string | undefined): string {
    const trimmed = raw?.trim() || DEFAULT_SITE_URL;
    return trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}

function buildSitemapXml(siteUrl: string): string {
    const enUrl = siteUrl;
    const arUrl = `${siteUrl}ar/`;
    const alternates = [
        `        <xhtml:link rel="alternate" hreflang="en" href="${enUrl}" />`,
        `        <xhtml:link rel="alternate" hreflang="ar" href="${arUrl}" />`,
        `        <xhtml:link rel="alternate" hreflang="x-default" href="${enUrl}" />`,
    ].join("\n");

    return [
        `<?xml version="1.0" encoding="UTF-8"?>`,
        `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">`,
        `    <url>`,
        `        <loc>${enUrl}</loc>`,
        alternates,
        `    </url>`,
        `    <url>`,
        `        <loc>${arUrl}</loc>`,
        alternates,
        `    </url>`,
        `</urlset>`,
        "",
    ].join("\n");
}

function buildSoftwareAppJsonLd(siteUrl: string, stats: WebsiteStats, isArabic: boolean): string {
    const reviewCount = stats.chromeReviews.replace(/,/g, "");
    const schema = {
        "@context": "https://schema.org",
        "@type": "SoftwareApplication",
        name: "TubeSize",
        applicationCategory: "BrowserApplication",
        operatingSystem: "Chrome, Firefox, Edge",
        url: isArabic ? `${siteUrl}ar/` : siteUrl,
        inLanguage: isArabic ? "ar" : "en",
        description: isArabic
            ? "اعرف حجم فيديو يوتيوب وتويتش وكيك قبل ما تشغله، وتابع استهلاك كل موقع."
            : "See what a YouTube, Twitch, or Kick video will cost before you press play, and track every website's data usage.",
        offers: {
            "@type": "Offer",
            price: "0",
            priceCurrency: "USD",
        },
        aggregateRating: {
            "@type": "AggregateRating",
            ratingValue: stats.chromeRating,
            ratingCount: reviewCount,
            bestRating: "5",
            worstRating: "1",
        },
    };
    return `<script type="application/ld+json">${JSON.stringify(schema)}</script>`;
}

function siteUrlPlugin(siteUrl: string, isRootPath: boolean, stats: WebsiteStats): Plugin {
    return {
        name: "tubesize-site-url",
        transformIndexHtml(html, ctx) {
            const isArabic = ctx.path.includes("/ar/");
            const jsonLd = buildSoftwareAppJsonLd(siteUrl, stats, isArabic);
            return html
                .replaceAll("%SITE_URL%", siteUrl)
                .replace("</head>", `        ${jsonLd}\n    </head>`);
        },
        generateBundle() {
            this.emitFile({
                type: "asset",
                fileName: "sitemap.xml",
                source: buildSitemapXml(siteUrl),
            });
            if (isRootPath) {
                this.emitFile({
                    type: "asset",
                    fileName: "robots.txt",
                    source: `User-agent: *\nAllow: /\n\nSitemap: ${siteUrl}sitemap.xml\n`,
                });
            }
        },
    };
}

const CHROME_EXTENSION_ID = "bdpkcpbkonollfbgcnkknkjdbfpacnoi";
const FIREFOX_ADDON_SLUG = "tubesize";
const EDGE_EXTENSION_ID = "mljmdmlkjajlklcaipidodlkfkcippka";
const GITHUB_REPO = "MohamedSayed0573/TubeSize_Extension";

interface WebsiteStats {
    users: string;
    chromeRating: string;
    chromeReviews: string;
    stars: number;
}

const FALLBACK_STATS: WebsiteStats = {
    users: "2,000+",
    chromeRating: "5.0",
    chromeReviews: "100",
    stars: 285,
};

async function fetchShieldsValue(url: string): Promise<string | null> {
    try {
        const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
        if (!res.ok) return null;
        const data: unknown = await res.json();
        if (typeof data !== "object" || data === null) return null;
        const value = "value" in data && typeof data.value === "string" ? data.value : null;
        const message = "message" in data && typeof data.message === "string" ? data.message : null;
        const raw = value ?? message;
        return raw && raw.trim().length > 0 ? raw.trim() : null;
    } catch {
        return null;
    }
}

async function fetchEdgeUsers(): Promise<number | null> {
    try {
        const res = await fetch(
            `https://microsoftedge.microsoft.com/addons/getproductdetailsbycrxid/${EDGE_EXTENSION_ID}`,
            { signal: AbortSignal.timeout(5000) },
        );
        if (!res.ok) return null;
        const data: unknown = await res.json();
        if (typeof data !== "object" || data === null) return null;
        if ("activeInstallCount" in data && typeof data.activeInstallCount === "number") {
            return Number.isFinite(data.activeInstallCount) && data.activeInstallCount > 0
                ? Math.round(data.activeInstallCount)
                : null;
        }
        return null;
    } catch {
        return null;
    }
}

function parseUsersCount(raw: string | null): number | null {
    if (!raw) return null;
    const compact = raw.replace(/,/g, "").trim();
    const kMatch = /^(\d+(?:\.\d+)?)k$/i.exec(compact);
    if (kMatch) {
        return Math.round(Number(kMatch[1]) * 1000);
    }
    const numMatch = /^(\d+)/.exec(compact);
    if (numMatch) {
        return Number(numMatch[1]);
    }
    return null;
}

function parseChromeRating(raw: string | null): string | null {
    if (!raw) return null;
    const match = /^(\d+(?:\.\d+)?)/.exec(raw);
    if (!match) return null;
    const val = Number(match[1]);
    return Number.isFinite(val) && val > 0 && val <= 5 ? val.toFixed(1) : null;
}

function parseChromeReviews(raw: string | null): string | null {
    if (!raw) return null;
    const match = /^(\d[\d,]*)/.exec(raw);
    if (!match) return null;
    const val = Number(match[1]!.replace(/,/g, ""));
    return Number.isFinite(val) && val > 0 ? val.toLocaleString("en-US") : null;
}

function parseGitHubStars(raw: string | null): number | null {
    if (!raw) return null;
    const compact = raw.replace(/,/g, "").trim();
    const kMatch = /^(\d+(?:\.\d+)?)k$/i.exec(compact);
    if (kMatch) {
        return Math.round(Number(kMatch[1]) * 1000);
    }
    const val = Number(compact);
    return Number.isFinite(val) && val > 0 ? Math.round(val) : null;
}

async function fetchBuildStats(): Promise<WebsiteStats> {
    const [chromeUsersRaw, firefoxUsersRaw, edgeUsers, ratingRaw, reviewsRaw, starsRaw] =
        await Promise.all([
            fetchShieldsValue(
                `https://img.shields.io/chrome-web-store/users/${CHROME_EXTENSION_ID}.json`,
            ),
            fetchShieldsValue(`https://img.shields.io/amo/users/${FIREFOX_ADDON_SLUG}.json`),
            fetchEdgeUsers(),
            fetchShieldsValue(
                `https://img.shields.io/chrome-web-store/rating/${CHROME_EXTENSION_ID}.json`,
            ),
            fetchShieldsValue(
                `https://img.shields.io/chrome-web-store/rating-count/${CHROME_EXTENSION_ID}.json`,
            ),
            fetchShieldsValue(`https://img.shields.io/github/stars/${GITHUB_REPO}.json`),
        ]);

    const chromeUsers = parseUsersCount(chromeUsersRaw);
    const firefoxUsers = parseUsersCount(firefoxUsersRaw);
    const totalUsers =
        chromeUsers !== null ? chromeUsers + (firefoxUsers ?? 0) + (edgeUsers ?? 0) : null;

    return {
        users:
            totalUsers !== null ? `${totalUsers.toLocaleString("en-US")}+` : FALLBACK_STATS.users,
        chromeRating: parseChromeRating(ratingRaw) ?? FALLBACK_STATS.chromeRating,
        chromeReviews: parseChromeReviews(reviewsRaw) ?? FALLBACK_STATS.chromeReviews,
        stars: parseGitHubStars(starsRaw) ?? FALLBACK_STATS.stars,
    };
}

export default defineConfig(async ({ command, mode }) => {
    const env = loadEnv(mode, ".", "VITE_");
    const siteUrl = normalizeSiteUrl(env.VITE_SITE_URL);
    const pathname = new URL(siteUrl).pathname;
    const base = command === "build" ? pathname : "/";
    const stats = command === "build" ? await fetchBuildStats() : FALLBACK_STATS;

    return {
        base,
        define: {
            TUBESIZE_WEBSITE_STATS: JSON.stringify(stats),
        },
        plugins: [react(), tailwindcss(), siteUrlPlugin(siteUrl, pathname === "/", stats)],
        build: {
            rollupOptions: {
                input: {
                    en: enEntry,
                    ar: arEntry,
                },
            },
        },
    };
});
