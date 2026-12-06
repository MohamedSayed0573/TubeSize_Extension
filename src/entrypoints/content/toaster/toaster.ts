import type { DisplayFormat } from "@app-types/platforms.types";
import { megabytesPerHour } from "@lib/format";
import { getSettings, saveSettings } from "@lib/settings";

import { createToast } from "./toast";

import toastCss from "@styles/toast.css?inline";

const HOST_ID = "TubeSize-Toast-Host";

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
        host = document.createElement("div");
        host.id = HOST_ID;
        document.body.append(host);
    }

    const shadowRoot = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    let style = shadowRoot.querySelector("style");
    if (!style) {
        style = document.createElement("style");
        style.textContent = toastCss;
    }

    shadowRoot.replaceChildren(
        style,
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
