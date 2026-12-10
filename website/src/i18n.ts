import { createInstance } from "i18next";
import LanguageDetector from "i18next-browser-languagedetector";
import { initReactI18next } from "react-i18next";

import ar from "./locales/ar.json";
import en from "./locales/en.json";

export type Lang = "en" | "ar";
export type BrowserId = "chrome" | "firefox" | "edge";

export interface BrowserMeta {
    id: BrowserId;
    url: string;
    icon: string;
    label: Record<Lang, string>;
    cta: Record<Lang, string>;
}

export const LINKS = {
    githubRepo: "https://github.com/MohamedSayed0573/TubeSize_Extension",
    githubProfile: "https://github.com/MohamedSayed0573",
    kofi: "https://ko-fi.com/mohamedsayed253",
} as const;

declare const TUBESIZE_WEBSITE_STATS: {
    readonly users: string;
    readonly chromeRating: string;
    readonly chromeReviews: string;
    readonly stars: number;
};

export const STATS = TUBESIZE_WEBSITE_STATS;

export function assetUrl(path: string): string {
    const base = import.meta.env.BASE_URL || "/";
    return `${base}${path.replace(/^\//, "")}`;
}

export function resolveLang(lng: string | undefined): Lang {
    return lng?.toLowerCase().startsWith("ar") ? "ar" : "en";
}

export function langPath(lang: Lang): string {
    const base = import.meta.env.BASE_URL || "/";
    return lang === "ar" ? `${base}ar/` : base;
}

export const BROWSERS: Record<BrowserId, BrowserMeta> = {
    chrome: {
        id: "chrome",
        url: "https://chromewebstore.google.com/detail/tubesize/bdpkcpbkonollfbgcnkknkjdbfpacnoi",
        icon: assetUrl("icons/chrome.svg"),
        label: { en: "Chrome", ar: "كروم" },
        cta: { en: "Add to Chrome — Free", ar: "أضف إلى كروم — مجاناً" },
    },
    firefox: {
        id: "firefox",
        url: "https://addons.mozilla.org/en-US/firefox/addon/tubesize/",
        icon: assetUrl("icons/firefox.svg"),
        label: { en: "Firefox", ar: "فايرفوكس" },
        cta: { en: "Add to Firefox — Free", ar: "أضف إلى فايرفوكس — مجاناً" },
    },
    edge: {
        id: "edge",
        url: "https://microsoftedge.microsoft.com/addons/detail/tubesize/mljmdmlkjajlklcaipidodlkfkcippka",
        icon: assetUrl("icons/edge.svg"),
        label: { en: "Edge", ar: "إيدج" },
        cta: { en: "Add to Edge — Free", ar: "أضف إلى إيدج — مجاناً" },
    },
};

export function detectBrowser(): BrowserId {
    if (typeof navigator === "undefined") return "chrome";
    const ua = navigator.userAgent;
    if (/Firefox\//i.test(ua)) return "firefox";
    if (/Edg\//i.test(ua)) return "edge";
    return "chrome";
}

const i18n = createInstance();

void i18n
    .use(LanguageDetector)
    .use(initReactI18next)
    .init({
        resources: {
            en: { translation: en },
            ar: { translation: ar },
        },
        supportedLngs: ["en", "ar"],
        fallbackLng: "en",
        load: "languageOnly",
        interpolation: {
            escapeValue: false,
        },
        detection: {
            order: ["path", "localStorage", "navigator", "htmlTag"],
            caches: ["localStorage"],
        },
    });

export default i18n;
