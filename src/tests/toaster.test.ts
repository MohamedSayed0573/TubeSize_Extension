import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import type { DisplayFormat } from "@app-types/platforms.types";
import { getSettings, saveSettings } from "@lib/settings";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import userEvent from "@testing-library/user-event";
import { fakeBrowser } from "@webext-core/fake-browser";

import { createToaster, unmountToast } from "@/entrypoints/content/toaster/toaster";
import { setLanguage } from "@/i18n/language";

beforeEach(async () => {
    await setLanguage("en");
});

afterEach(async () => {
    unmountToast();
    await setLanguage("en");
});

const vodFormats: DisplayFormat[] = [
    {
        kind: "vod",
        key: 313,
        resolution: 2160,
        sizeBytes: 900_000_000,
        sizePerSecondBytes: 250_000,
    },
    {
        kind: "vod",
        key: 271,
        resolution: 1440,
        sizeBytes: 600_000_000,
        sizePerSecondBytes: 180_000,
    },
    {
        kind: "vod",
        key: 136,
        resolution: 720,
        sizeBytes: 300_000_000,
        sizePerSecondBytes: 83_333,
    },
];

const liveFormats: DisplayFormat[] = [
    {
        kind: "live",
        key: 1080,
        resolution: 1080,
        sizePerSecondBytes: 250_000,
    },
];

function getToastHost(): HTMLElement | null {
    return document.querySelector("#TubeSize-Toast-Host");
}

function getToastShadowRoot(): ShadowRoot | null {
    return getToastHost()?.shadowRoot ?? null;
}

function getToastContainer(): HTMLElement {
    const container = getToastShadowRoot()?.querySelector<HTMLElement>(".container");
    if (!container) throw new Error("Expected toast .container inside Shadow DOM");
    return container;
}

describe("createToaster", () => {
    test("mounts total and hourly usage inside an open Shadow DOM with encapsulated styles and skips below threshold", async () => {
        const toaster = createToaster();

        await toaster.show({ formats: vodFormats, currentQuality: 720, thresholdMbph: 500 });
        expect(getToastHost()).not.toBeInTheDocument();

        await toaster.show({ formats: vodFormats, currentQuality: 480, thresholdMbph: 500 });
        expect(getToastHost()).not.toBeInTheDocument();

        await toaster.show({ formats: vodFormats, currentQuality: 2160, thresholdMbph: 500 });
        const host = getToastHost();
        expect(host).toBeInTheDocument();
        expect(host).toBeEmptyDOMElement();
        expect(host?.querySelector(".container")).not.toBeInTheDocument();

        const shadowRoot = host?.shadowRoot;
        expect(shadowRoot).not.toBeNull();

        const styles = shadowRoot?.querySelectorAll("style");
        expect(styles).toHaveLength(1);
        expect(styles?.[0]?.textContent).toContain(":host");
        expect(styles?.[0]?.textContent).toContain("all: initial");
        expect(styles?.[0]?.textContent).toContain(".container");

        const container = shadowRoot?.querySelector(".container");
        expect(container).toBeInTheDocument();
        expect(container).toHaveTextContent("Current Quality: 2160p");
        expect(container).toHaveTextContent("Total Usage: 900 MB");
        expect(container).toHaveTextContent("Per Hour Usage: 900 MB");
        expect(container).toHaveAttribute("dir", "ltr");
    });

    test("re-mounting updates toast content inside the existing Shadow DOM without duplicating style nodes", async () => {
        const toaster = createToaster();

        await toaster.show({ formats: vodFormats, currentQuality: 2160, thresholdMbph: 500 });
        const initialHost = getToastHost();
        const initialShadowRoot = getToastShadowRoot();
        const initialStyle = initialShadowRoot?.querySelector("style");
        expect(getToastContainer()).toHaveTextContent("Current Quality: 2160p");

        await toaster.show({ formats: vodFormats, currentQuality: 1440, thresholdMbph: 500 });
        const updatedHost = getToastHost();
        const updatedShadowRoot = getToastShadowRoot();
        expect(updatedHost).toBe(initialHost);
        expect(updatedShadowRoot).toBe(initialShadowRoot);
        expect(updatedShadowRoot?.querySelectorAll("style")).toHaveLength(1);
        expect(updatedShadowRoot?.querySelector("style")).toBe(initialStyle);
        expect(updatedShadowRoot?.querySelectorAll(".container")).toHaveLength(1);
        expect(getToastContainer()).toHaveTextContent("Current Quality: 1440p");
        expect(getToastContainer()).toHaveTextContent("Total Usage: 600 MB");
    });

    test("renders hourly usage without total size on live streams and supports Arabic RTL inside Shadow DOM", async () => {
        await setLanguage("ar");
        const toaster = createToaster();

        await toaster.show({ formats: liveFormats, currentQuality: 1080, thresholdMbph: 500 });
        const host = getToastHost();
        expect(host).toBeInTheDocument();
        expect(host).toBeEmptyDOMElement();

        const container = getToastContainer();
        expect(container).toHaveAttribute("dir", "rtl");
        expect(container).toHaveAttribute("lang", "ar");
        expect(container).not.toHaveTextContent("Total Usage:");
    });

    test("OK button inside Shadow DOM unmounts toast without disabling alerts", async () => {
        const user = userEvent.setup();
        const controller = new AbortController();
        const toaster = createToaster(controller.signal);

        await toaster.show({ formats: vodFormats, currentQuality: 2160, thresholdMbph: 500 });
        const okBtn = within(getToastContainer()).getByRole("button", { name: "OK" });

        await user.click(okBtn);
        expect(getToastHost()).not.toBeInTheDocument();
        expect((await getSettings()).toasterEnabled).toBe(true);

        await toaster.show({ formats: vodFormats, currentQuality: 2160, thresholdMbph: 500 });
        expect(getToastHost()).toBeInTheDocument();

        controller.abort();
        expect(getToastHost()).not.toBeInTheDocument();
    });

    test("clicking OK cancels a pending show call while keeping future resolution alerts active", async () => {
        const controller = new AbortController();
        const toaster = createToaster(controller.signal);

        await toaster.show({ formats: vodFormats, currentQuality: 2160, thresholdMbph: 500 });
        const okBtn = within(getToastContainer()).getByRole("button", { name: "OK" });

        const pendingShow = toaster.show({
            formats: vodFormats,
            currentQuality: 2160,
            thresholdMbph: 500,
        });
        fireEvent.click(okBtn);
        await pendingShow;

        expect(getToastHost()).not.toBeInTheDocument();

        await toaster.show({ formats: vodFormats, currentQuality: 2160, thresholdMbph: 500 });
        expect(getToastHost()).toBeInTheDocument();
    });

    test("Disable alerts button persists toasterEnabled=false, shows Settings re-enable hint, and blocks further toasts until re-enabled", async () => {
        const user = userEvent.setup();
        const toaster = createToaster();

        await toaster.show({ formats: vodFormats, currentQuality: 2160, thresholdMbph: 500 });
        const ui = within(getToastContainer());
        expect(ui.getByText(/Settings/)).toBeInTheDocument();

        const disableBtn = ui.getByRole("button", { name: "Disable alerts" });

        await user.click(disableBtn);
        await waitFor(() => {
            expect(getToastHost()).not.toBeInTheDocument();
        });

        await toaster.show({ formats: vodFormats, currentQuality: 2160, thresholdMbph: 500 });
        expect(getToastHost()).not.toBeInTheDocument();
        expect((await getSettings()).toasterEnabled).toBe(false);

        await saveSettings({ toasterEnabled: true });
        await toaster.show({ formats: vodFormats, currentQuality: 2160, thresholdMbph: 500 });
        expect(getToastHost()).toBeInTheDocument();
    });

    test("unmounts an existing toast when quality drops at or below threshold or becomes unmapped", async () => {
        const toaster = createToaster();

        await toaster.show({ formats: vodFormats, currentQuality: 2160, thresholdMbph: 500 });
        expect(getToastHost()).toBeInTheDocument();

        await toaster.show({ formats: vodFormats, currentQuality: 720, thresholdMbph: 500 });
        expect(getToastHost()).not.toBeInTheDocument();

        await toaster.show({ formats: vodFormats, currentQuality: 2160, thresholdMbph: 500 });
        expect(getToastHost()).toBeInTheDocument();

        // Exact threshold boundary (250_000 B/s * 3600 = 900 MB/h <= 900)
        await toaster.show({ formats: vodFormats, currentQuality: 2160, thresholdMbph: 900 });
        expect(getToastHost()).not.toBeInTheDocument();

        await toaster.show({ formats: vodFormats, currentQuality: 2160, thresholdMbph: 500 });
        expect(getToastHost()).toBeInTheDocument();

        // Unmapped resolution (not present in vodFormats)
        await toaster.show({ formats: vodFormats, currentQuality: 480, thresholdMbph: 500 });
        expect(getToastHost()).not.toBeInTheDocument();
    });

    test("aborting signal cancels an in-flight show call", async () => {
        const controller = new AbortController();
        const toaster = createToaster(controller.signal);

        const pending = toaster.show({
            formats: vodFormats,
            currentQuality: 2160,
            thresholdMbph: 500,
        });
        controller.abort();
        await pending;

        expect(getToastHost()).not.toBeInTheDocument();
    });

    test("superseded show() returning toasterEnabled=false does not unmount a newer toast", async () => {
        const toaster = createToaster();
        const originalGet = fakeBrowser.storage.sync.get.bind(fakeBrowser.storage.sync);
        let releaseStaleRead: (() => void) | undefined;
        let blockedFirstToasterRead = false;

        const getSpy = spyOn(fakeBrowser.storage.sync, "get").mockImplementation(
            async (keys?: unknown) => {
                const isToasterKey =
                    keys === "toasterEnabled" ||
                    (Array.isArray(keys) && keys.includes("toasterEnabled")) ||
                    (typeof keys === "object" && keys !== null && "toasterEnabled" in keys);
                if (isToasterKey && !blockedFirstToasterRead) {
                    blockedFirstToasterRead = true;
                    await new Promise<void>((resolve) => {
                        releaseStaleRead = resolve;
                    });
                    return { toasterEnabled: false };
                }
                return originalGet(keys as never);
            },
        );

        try {
            const staleShow = toaster.show({
                formats: vodFormats,
                currentQuality: 2160,
                thresholdMbph: 500,
            });
            await waitFor(() => {
                expect(releaseStaleRead).toBeDefined();
            });

            // A newer show() supersedes the stale call and mounts its toast.
            await toaster.show({
                formats: vodFormats,
                currentQuality: 1440,
                thresholdMbph: 500,
            });
            expect(getToastHost()).toBeInTheDocument();

            // Now the stale read resolves with toasterEnabled: false.
            releaseStaleRead!();
            await staleShow;

            // The newer toast must remain mounted.
            expect(getToastHost()).toBeInTheDocument();
            expect(getToastContainer()).toHaveTextContent("Current Quality: 1440p");
        } finally {
            getSpy.mockRestore();
        }
    });

    test("failed Disable alerts save keeps the toast visible for retry without unhandled rejection", async () => {
        const user = userEvent.setup();
        const toaster = createToaster();
        await toaster.show({ formats: vodFormats, currentQuality: 2160, thresholdMbph: 500 });

        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        const setSpy = spyOn(fakeBrowser.storage.sync, "set").mockImplementationOnce(() =>
            Promise.reject(new Error("sync quota exceeded")),
        );

        try {
            const disableBtn = within(getToastContainer()).getByRole("button", {
                name: "Disable alerts",
            });

            await user.click(disableBtn);
            await waitFor(() => {
                expect(consoleErrorSpy).toHaveBeenCalled();
            });

            // Failed save must not falsely dismiss the toast.
            expect(getToastHost()).toBeInTheDocument();
            expect((await getSettings()).toasterEnabled).toBe(true);

            // Retrying succeeds and dismisses the toast.
            await user.click(disableBtn);
            await waitFor(() => {
                expect(getToastHost()).not.toBeInTheDocument();
            });
            expect((await getSettings()).toasterEnabled).toBe(false);
        } finally {
            setSpy.mockRestore();
            consoleErrorSpy.mockRestore();
        }
    });

    test("handles getSettings() rejection inside show() without throwing or mounting a toast", async () => {
        const toaster = createToaster();
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        const getSpy = spyOn(fakeBrowser.storage.sync, "get").mockImplementation(() =>
            Promise.reject(new Error("Extension context invalidated")),
        );

        try {
            await expect(
                toaster.show({ formats: vodFormats, currentQuality: 2160, thresholdMbph: 500 }),
            ).resolves.toBeUndefined();
            expect(getToastHost()).not.toBeInTheDocument();
            expect(consoleErrorSpy).toHaveBeenCalled();
        } finally {
            getSpy.mockRestore();
            consoleErrorSpy.mockRestore();
        }
    });
});
