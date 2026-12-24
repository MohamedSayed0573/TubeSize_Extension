import { buildExtensionPagePath, type ExtensionPageTarget } from "@shared/extension/routes";

export function chromeNavigate(target: ExtensionPageTarget | undefined) {
    if (!target) return;
    void chrome.tabs.create({
        url: chrome.runtime.getURL(buildExtensionPagePath(target)),
    });
}

export async function getActiveTab(): Promise<{ tabId?: number; tabUrl?: string }> {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return {
        tabId: activeTab?.id,
        tabUrl: activeTab?.url,
    };
}

export function isToolbarPopup(): boolean {
    try {
        return chrome.extension.getViews({ type: "popup" }).includes(window);
    } catch {
        return false;
    }
}

export function getExtensionVersion(): string {
    return chrome.runtime.getManifest().version;
}

export function isFirefox(): boolean {
    return import.meta.env.FIREFOX;
}

export function faviconURL(u: string | undefined) {
    try {
        if (!u) return;
        const url = new URL(chrome.runtime.getURL("/_favicon/"));
        url.searchParams.set("pageUrl", u);
        url.searchParams.set("size", "32");
        return url.href;
    } catch {
        return;
    }
}

export function originFaviconURL(origin: string | undefined) {
    try {
        if (!origin) return;
        const url = new URL("/favicon.ico", origin);
        if (url.protocol !== "http:" && url.protocol !== "https:") return;
        return url.href;
    } catch {
        return;
    }
}
