import type { Page } from "@playwright/test";

export interface PageSummary {
    url: string;
    hash: string;
    dir: string;
    heading: string | null;
    textLength: number;
    hasErrorBoundary: boolean;
}

type PopupUiState = "no-video" | "playlist" | "error" | null;

export interface UiReadinessResult extends PageSummary {
    ready: boolean;
    popupState: PopupUiState;
    hasPopupSwitcher: boolean;
    errorCode: string | null;
}

/**
 * Pure browser-context DOM probe serialized into Chromium `page.evaluate` and
 * Firefox RDP `evaluateJSAsync`. Must not reference outer variables or imports.
 */
export function inspectUiReadiness(): UiReadinessResult {
    const root = document.getElementById("root") ?? document.body;
    const text = (root?.innerText || "").trim();
    const hasErrorBoundary = root?.querySelector("[data-error-boundary]") !== null;
    const ready =
        text.length > 0 &&
        !root?.querySelector('[data-slot="skeleton"], .animate-spin, [role="progressbar"]');
    const errorEl = root?.querySelector<HTMLElement>("[data-error-code]");
    const errorCode = errorEl?.getAttribute("data-error-code") ?? null;
    let popupState: PopupUiState = null;
    if (errorCode !== null) {
        popupState = "error";
    } else if (root?.querySelector('[data-popup-state="no-video"]') !== null) {
        popupState = "no-video";
    } else if (root?.querySelector("[data-popup-playlist]") !== null) {
        popupState = "playlist";
    }
    const hasPopupSwitcher = root?.querySelector("[data-popup-switcher]") !== null;
    return {
        url: location.href,
        hash: location.hash,
        dir: document.documentElement.dir || "ltr",
        heading: root?.querySelector("h1, h2, h3")?.textContent?.trim() ?? null,
        textLength: text.length,
        ready,
        hasErrorBoundary,
        popupState,
        hasPopupSwitcher,
        errorCode,
    };
}

export interface WaitForSettleOptions {
    timeoutMs?: number;
    requireFormats?: boolean;
    settleDelayMs?: number;
}

export async function waitForSettle(
    page: Page,
    timeoutOrOpts: number | WaitForSettleOptions = 6000,
): Promise<boolean> {
    const timeoutMs =
        typeof timeoutOrOpts === "number" ? timeoutOrOpts : (timeoutOrOpts.timeoutMs ?? 6000);
    const requireFormats =
        typeof timeoutOrOpts === "number" ? false : (timeoutOrOpts.requireFormats ?? false);
    const settleDelayMs =
        typeof timeoutOrOpts === "number" ? 200 : (timeoutOrOpts.settleDelayMs ?? 200);

    const ready = await page
        .waitForFunction(
            (needFormats: boolean) => {
                const root = document.getElementById("root") ?? document.body;
                if (!root) return false;
                if (
                    root.querySelector(
                        '[data-slot="skeleton"], .animate-spin, [role="progressbar"]',
                    )
                )
                    return false;
                const txt = root.innerText.trim();
                if (txt.length === 0) return false;
                if (needFormats) {
                    return /\b\d+p\b/.test(txt) && /\b(?:B|KB|MB|GB)\b/.test(txt);
                }
                return true;
            },
            requireFormats,
            { timeout: timeoutMs },
        )
        .then(() => true)
        .catch(() => false);
    if (settleDelayMs > 0) {
        await page
            .evaluate(async () => {
                if (document.fonts?.ready) await document.fonts.ready;
                await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            })
            .catch(() => {});
        await page.waitForTimeout(settleDelayMs);
    }
    return ready;
}

export async function readPageSummary(page: Page): Promise<PageSummary> {
    const { url, hash, dir, heading, textLength, hasErrorBoundary } =
        await page.evaluate(inspectUiReadiness);
    return { url, hash, dir, heading, textLength, hasErrorBoundary };
}
