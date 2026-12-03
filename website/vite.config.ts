import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

const DEFAULT_SITE_URL = "https://mohamedsayed0573.github.io/TubeSize_Extension/";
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

function siteUrlPlugin(siteUrl: string, isRootPath: boolean): Plugin {
    return {
        name: "tubesize-site-url",
        transformIndexHtml(html) {
            return html.replaceAll("%SITE_URL%", siteUrl);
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

export default defineConfig(({ command, mode }) => {
    const env = loadEnv(mode, ".", "VITE_");
    const siteUrl = normalizeSiteUrl(env.VITE_SITE_URL);
    const pathname = new URL(siteUrl).pathname;
    const base = command === "build" ? pathname : "/";

    return {
        base,
        plugins: [react(), tailwindcss(), siteUrlPlugin(siteUrl, pathname === "/")],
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
