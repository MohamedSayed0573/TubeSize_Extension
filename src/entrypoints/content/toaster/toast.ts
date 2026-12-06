import type { DisplayFormat } from "@app-types/platforms.types";
import { formatBytes, formatRate } from "@lib/format";
import van from "vanjs-core";

import { getLanguage } from "@/i18n/language";
import { t } from "@/i18n/t";

const { button, div, span } = van.tags;

export type ToastOptions = {
    currentQuality: number;
    thresholdMbph: number;
    format: DisplayFormat;
    okOnClick: () => void;
    disableOnClick: () => void;
};

export function createToast({
    currentQuality,
    thresholdMbph,
    format,
    okOnClick,
    disableOnClick,
}: ToastOptions): HTMLElement {
    const language = getLanguage();

    return div(
        { class: "container", lang: language, dir: language === "ar" ? "rtl" : "ltr" },
        div({ class: "title" }, t("toast_title")),
        div(
            { class: "toast" },
            t("toast_body", [currentQuality, thresholdMbph]),
            div(
                span({ class: "current-quality" }, t("toast_currentQuality", [currentQuality])),
                div(
                    { class: "toast-inner" },
                    format.kind === "vod"
                        ? span(t("toast_totalUsage", [formatBytes(format.sizeBytes)]))
                        : null,
                    span(t("toast_perHourUsage", [formatRate(format.sizePerSecondBytes, "hour")])),
                ),
            ),
            span({ class: "settings-hint" }, t("toast_settingsHint")),
        ),
        div(
            { class: "actions" },
            button({ class: "firstBtn", onclick: okOnClick }, t("toast_ok")),
            button({ onclick: disableOnClick }, t("toast_disableAlerts")),
        ),
    );
}
