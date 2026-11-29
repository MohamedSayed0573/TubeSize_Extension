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
    let pendingController: AbortController | undefined;
    let pendingDisable: Promise<void> | undefined;

    const dismiss = () => {
        pendingController?.abort();
        pendingController = undefined;
        unmountToast();
    };

    const disable = () => {
        const write = saveSettings({ toasterEnabled: false });
        pendingDisable = write;
        void write.finally(() => {
            if (pendingDisable === write) {
                pendingDisable = undefined;
            }
        });
        dismiss();
    };

    signal?.addEventListener("abort", dismiss, { once: true });

    const show = async ({ formats, currentQuality, thresholdMbph }: ShowToastOptions) => {
        if (signal?.aborted) return;

        pendingController?.abort();
        const requestController = new AbortController();
        pendingController = requestController;

        try {
            const format = formats.find((candidate) => candidate.resolution === currentQuality);
            if (!format || megabytesPerHour(format.sizePerSecondBytes) <= thresholdMbph) {
                unmountToast();
                return;
            }

            if (pendingDisable) {
                await pendingDisable;
            }
            if (!(await getSettings()).toasterEnabled) {
                unmountToast();
                return;
            }
            if (signal?.aborted || requestController.signal.aborted) return;

            mountToast({ currentQuality, thresholdMbph, format }, dismiss, disable);
        } finally {
            if (pendingController === requestController) {
                pendingController = undefined;
            }
        }
    };

    return { show, dismiss };
}
