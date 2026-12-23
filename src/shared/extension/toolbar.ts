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

export interface ToolbarLayout {
    /** The browser's own direction, which can differ from TubeSize's. In "rtl" the toolbar buttons are on the left. */
    dir: "ltr" | "rtl";
    puzzleOffsetPx: number;
    iconOffsetPx: number;
}

/**
 * Where the extensions button and a pinned TubeSize icon sit, as distances from the side of the page
 * the toolbar buttons are on. Measured in Chrome 159 and Edge 159. No API reports the position and extra
 * buttons ("Sign in", downloads) shift it, so treat it as a hint.
 */
export function getToolbarLayout(): ToolbarLayout {
    const puzzleOffsetPx = /\bEdg\//.test(navigator.userAgent) ? 248 : 114;
    return {
        dir: chrome.i18n.getMessage("@@bidi_dir") === "rtl" ? "rtl" : "ltr",
        puzzleOffsetPx,
        iconOffsetPx: puzzleOffsetPx + 36,
    };
}
