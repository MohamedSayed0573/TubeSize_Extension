import type { DisplayFormat } from "@app-types/platforms.types";
import { formatBytes, formatRate, megabytesPerHour } from "@lib/format";
import { getSettings, saveSettings } from "@lib/settings";
import van from "vanjs-core";

import { getLanguage } from "@/i18n/language";
import { t } from "@/i18n/t";

import toastCss from "@styles/toast.css?inline";

const HOST_ID = "TubeSize-Toast-Host";
const { button, div, span, style } = van.tags;

type ToastOptions = {
    currentQuality: number;
    thresholdMbph: number;
    format: DisplayFormat;
    okOnClick: () => void;
    disableOnClick: () => void;
};

function createToast({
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

export function unmountToast() {
    document.querySelector(`#${HOST_ID}`)?.remove();
}

function mountToast(
    options: {
        currentQuality: number;
        thresholdMbph: number;
        format: DisplayFormat;
    },
    dismiss: () => void,
    disable: () => void,
) {
    let host = document.querySelector<HTMLDivElement>(`#${HOST_ID}`);
    if (!host) {
        host = div({ id: HOST_ID });
        document.body.append(host);
    }

    const shadowRoot = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    const styleEl = shadowRoot.querySelector("style") ?? style(toastCss);

    shadowRoot.replaceChildren(
        styleEl,
        createToast({
            ...options,
            okOnClick: dismiss,
            disableOnClick: disable,
        }),
    );
}

type ShowToastOptions = {
    formats: readonly DisplayFormat[];
    currentQuality: number;
    thresholdMbph: number;
};

type Toaster = {
    show: (options: ShowToastOptions) => Promise<void>;
    dismiss: () => void;
};

export function createToaster(signal?: AbortSignal): Toaster {
    let showId = 0;
    let disabled = false;

    const dismiss = () => {
        showId += 1;
        unmountToast();
    };

    const disable = () => {
        disabled = true;
        dismiss();
        void saveSettings({ toasterEnabled: false }).catch((err: unknown) => {
            console.error("Failed to disable usage alerts:", err);
        });
    };

    signal?.addEventListener("abort", dismiss, { once: true });

    const show = async ({ formats, currentQuality, thresholdMbph }: ShowToastOptions) => {
        if (disabled || signal?.aborted) return;

        const currentShowId = ++showId;

        try {
            const format = formats.find((candidate) => candidate.resolution === currentQuality);
            if (!format || megabytesPerHour(format.sizePerSecondBytes) <= thresholdMbph) {
                unmountToast();
                return;
            }

            const { toasterEnabled } = await getSettings();
            if (disabled || signal?.aborted || currentShowId !== showId) return;
            if (!toasterEnabled) {
                unmountToast();
                return;
            }

            mountToast({ currentQuality, thresholdMbph, format }, dismiss, disable);
        } catch (err) {
            if (signal?.aborted || currentShowId !== showId) return;
            console.error("Failed to show usage alert toast:", err);
        }
    };

    return { show, dismiss };
}
