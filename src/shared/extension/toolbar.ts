export interface ToolbarState {
    pinned: boolean;
    open: "popup" | "dashboard" | undefined;
}

/** Whether TubeSize is pinned, and which of its pages the user has open. */
export async function readToolbarState(): Promise<ToolbarState> {
    const { isOnToolbar } = await chrome.action.getUserSettings();
    return { pinned: isOnToolbar, open: readOpenPage() };
}

function readOpenPage(): ToolbarState["open"] {
    const tabs = chrome.extension.getViews({ type: "tab" });
    if (tabs.some((view) => view.location.pathname === "/dashboard.html")) return "dashboard";
    return chrome.extension.getViews({ type: "popup" }).length > 0 ? "popup" : undefined;
}

export type BrowserDir = "ltr" | "rtl";

/** The browser's own direction, which can differ from TubeSize's. In "rtl" the toolbar buttons are on the left. */
export function getBrowserDir(): BrowserDir {
    return chrome.i18n.getMessage("@@bidi_dir") === "rtl" ? "rtl" : "ltr";
}
