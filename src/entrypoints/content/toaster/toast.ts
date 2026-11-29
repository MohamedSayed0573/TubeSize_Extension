import type { DisplayFormat } from "@app-types/platforms.types";
import { formatBytes, formatRate } from "@lib/format";

import { getLanguage } from "@/i18n/language";
import { t } from "@/i18n/t";

export type ToastOptions = {
    currentQuality: number;
    thresholdMbph: number;
    format: DisplayFormat;
    okOnClick: () => void;
    disableOnClick: () => void;
};

function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

export function createToast({
    currentQuality,
    thresholdMbph,
    format,
    okOnClick,
    disableOnClick,
}: ToastOptions): HTMLElement {
    const language = getLanguage();
    const isArabic = language === "ar";
    const container = el("div", "container");
    container.lang = language;
    container.dir = isArabic ? "rtl" : "ltr";

    const row = el("div");
    row.append(el("span", "current-quality", t("toast_currentQuality", [currentQuality])));

    const inner = el("div", "toast-inner");
    if (format.kind === "vod") {
        inner.append(el("span", undefined, t("toast_totalUsage", [formatBytes(format.sizeBytes)])));
    }
    inner.append(
        el(
            "span",
            undefined,
            t("toast_perHourUsage", [formatRate(format.sizePerSecondBytes, "hour")]),
        ),
    );
    row.append(inner);

    const okBtn = el("button", "firstBtn", t("toast_ok"));
    okBtn.addEventListener("click", okOnClick);

    const disableBtn = el("button", undefined, t("toast_disableAlerts"));
    disableBtn.addEventListener("click", disableOnClick);

    const toast = el("div", "toast", t("toast_body", [currentQuality, thresholdMbph]));
    toast.append(row);
    toast.append(el("span", "settings-hint", t("toast_settingsHint")));

    const actions = el("div", "actions");
    actions.append(okBtn, disableBtn);

    container.append(el("div", "title", t("toast_title")), toast, actions);

    return container;
}
