import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

const DEFAULT_SITE_URL = "https://mohamedsayed0573.github.io/TubeSize_Extension/";

function normalizeSiteUrl(raw: string | undefined): string {
    const trimmed = raw?.trim() || DEFAULT_SITE_URL;
    return trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}

function siteUrlPlugin(siteUrl: string): Plugin {
    return {
        name: "tubesize-site-url",
        transformIndexHtml(html) {
            return html.replaceAll("%SITE_URL%", siteUrl);
        },
    };
}

export default defineConfig(({ command, mode }) => {
    const env = loadEnv(mode, ".", "VITE_");
    const siteUrl = normalizeSiteUrl(env.VITE_SITE_URL);
    const base = command === "build" ? new URL(siteUrl).pathname : "/";

    return {
        base,
        plugins: [react(), tailwindcss(), siteUrlPlugin(siteUrl)],
    };
});
