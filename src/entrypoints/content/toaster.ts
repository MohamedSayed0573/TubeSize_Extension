import type { DisplayFormat } from "@app-types/platforms.types";
import {
    getSettings,
    isToasterSnoozed,
    saveSettings,
    snoozeToaster,
} from "@shared/extension/settings";
import { formatBytes, formatRate, megabytesPerHour } from "@shared/utils/format";
import van from "vanjs-core";

import { getLanguage } from "@/i18n/language";
import { t } from "@/i18n/t";

import { mountShadowHost, unmountShadowHost } from "./shadowHost";

import toastCss from "@styles/toast.css?inline";

const HOST_ID = "TubeSize-Toast-Host";
const SVG_NS = "http://www.w3.org/2000/svg";
const { button, div, span } = van.tags;

function svgEl<K extends keyof SVGElementTagNameMap>(
    tag: K,
    attrs: Record<string, string>,
    children: SVGElement[] = [],
): SVGElementTagNameMap[K] {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) {
        el.setAttribute(key, value);
    }
    el.append(...children);
    return el;
}

function createIcon(...children: SVGElement[]): SVGSVGElement {
    return svgEl(
        "svg",
        {
            class: "btn-icon",
            viewBox: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "2",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
            "aria-hidden": "true",
        },
        children,
    );
}

const okIcon = () => createIcon(svgEl("path", { d: "M20 6 9 17l-5-5" }));
const snoozeIcon = () =>
    createIcon(
        svgEl("circle", { cx: "12", cy: "12", r: "10" }),
        svgEl("path", { d: "M12 6v6l4 2" }),
    );
const disableIcon = () =>
    createIcon(
        svgEl("path", { d: "M10.268 21a2 2 0 0 0 3.464 0" }),
        svgEl("path", {
            d: "M17 17H4a1 1 0 0 1-.74-1.673C4.59 13.956 6 12.499 6 8a6 6 0 0 1 .258-1.742",
        }),
        svgEl("path", { d: "m2 2 20 20" }),
        svgEl("path", { d: "M8.668 3.01A6 6 0 0 1 18 8c0 2.687.77 4.653 1.707 6.05" }),
    );

type ToastOptions = {
    currentQuality: number;
    thresholdMbph: number;
    format: DisplayFormat;
    okOnClick: () => void;
    snoozeOnClick: () => void;
    disableOnClick: () => void;
};

function createToast({
    currentQuality,
    thresholdMbph,
    format,
    okOnClick,
    snoozeOnClick,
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
            button({ class: "firstBtn", onclick: okOnClick }, okIcon(), t("toast_ok")),
            button({ onclick: snoozeOnClick }, snoozeIcon(), t("toast_snooze")),
            button({ onclick: disableOnClick }, disableIcon(), t("toast_disableAlerts")),
        ),
    );
}

export function unmountToast() {
    unmountShadowHost(HOST_ID);
}

function mountToast(
    options: {
        currentQuality: number;
        thresholdMbph: number;
        format: DisplayFormat;
    },
    dismiss: () => void,
    snooze: () => void,
    disable: () => void,
) {
    mountShadowHost({
        id: HOST_ID,
        css: toastCss,
        content: createToast({
            ...options,
            okOnClick: dismiss,
            snoozeOnClick: snooze,
            disableOnClick: disable,
        }),
    });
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

    const snooze = () => {
        dismiss();
        void snoozeToaster().catch((err: unknown) => {
            console.error("Failed to snooze usage alerts:", err);
        });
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

            const [{ toasterEnabled }, snoozed] = await Promise.all([
                getSettings(),
                isToasterSnoozed(),
            ]);
            if (disabled || signal?.aborted || currentShowId !== showId) return;
            if (!toasterEnabled || snoozed) {
                unmountToast();
                return;
            }

            mountToast({ currentQuality, thresholdMbph, format }, dismiss, snooze, disable);
        } catch (err) {
            if (signal?.aborted || currentShowId !== showId) return;
            console.error("Failed to show usage alert toast:", err);
        }
    };

    return { show, dismiss };
}
