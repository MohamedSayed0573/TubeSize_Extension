import { afterEach, describe, expect, spyOn, test } from "bun:test";

import type { MediaEstimate } from "@app-types/platforms.types";
import useSettings from "@hooks/useSettings";
import {
    getPopupIncludeAudio,
    getSettings,
    saveSettings,
    setPopupIncludeAudio,
} from "@lib/settings";
import FormatView from "@pages/popup/platforms/formatView";
import AdvancedViewSettings from "@pages/settings/advancedViewSettings";
import DownloadTrackingSettings from "@pages/settings/downloadTrackingSettings";
import HoverPreviewSettings from "@pages/settings/hoverPreviewSettings";
import ToasterSettings from "@pages/settings/toasterSettings";
import { onlineManager } from "@tanstack/react-query";
import { fakeBrowser } from "@webext-core/fake-browser";

import { t } from "@/i18n/t";

import { renderApp, screen, waitFor } from "./render";

function ToasterSettingsHarness() {
    const { query } = useSettings();
    if (!query.data) return null;
    return <ToasterSettings settingsState={query.data} />;
}

function AdvancedViewSettingsHarness() {
    const { query } = useSettings();
    if (!query.data) return null;
    return <AdvancedViewSettings settingsState={query.data} />;
}

function HoverPreviewSettingsHarness() {
    const { query } = useSettings();
    if (!query.data) return null;
    return <HoverPreviewSettings settingsState={query.data} />;
}

const vodEstimateWithAudio: MediaEstimate = {
    platform: "youtube",
    contentType: "vod",
    title: "Test Video",
    durationSeconds: 600,
    formats: [
        {
            kind: "vod",
            resolution: 1080,
            formatId: 399,
            codec: "av01",
            fps: 30,
            sizeBytes: 60_000_000,
            sizePerSecondBytes: 100_000,
        },
    ],
    audio: {
        formatId: 251,
        codec: "opus",
        sizeBytes: 40_000_000,
        bytesPerSecond: 66_667,
        itags: [{ formatId: 251, codec: "opus", sizeBytes: 40_000_000 }],
    },
};

describe("settings and popup switches", () => {
    const spies: Array<{ mockRestore: () => void }> = [];

    afterEach(() => {
        onlineManager.setOnline(true);
        for (const spy of spies.splice(0)) {
            spy.mockRestore();
        }
    });

    test("clicking toasterThresholdToggle label toggles, disables while pending, and persists toasterEnabled", async () => {
        const { queryClient, user } = renderApp(<ToasterSettingsHarness />, {
            providers: "query",
            retry: false,
        });

        const switchEl = await screen.findByRole("switch");
        const label = screen.getByText(t("settings_toaster_enable"));
        expect(switchEl.getAttribute("aria-checked")).toBe("true");

        const realSet = fakeBrowser.storage.sync.set.bind(fakeBrowser.storage.sync);
        let releaseWrite: (() => void) | undefined;
        const writeGate = new Promise<void>((resolve) => {
            releaseWrite = resolve;
        });
        spies.push(
            spyOn(fakeBrowser.storage.sync, "set").mockImplementation((items) =>
                writeGate.then(() => realSet(items)),
            ),
        );

        await user.click(label);
        await waitFor(() => {
            expect(switchEl.getAttribute("aria-disabled")).toBe("true");
        });

        releaseWrite?.();
        await waitFor(async () => {
            expect(queryClient.isMutating()).toBe(0);
            expect((await getSettings()).toasterEnabled).toBe(false);
            expect(switchEl.getAttribute("aria-checked")).toBe("false");
            expect(switchEl.getAttribute("aria-disabled")).not.toBe("true");
        });

        await user.click(label);
        await waitFor(async () => {
            expect(queryClient.isMutating()).toBe(0);
            expect((await getSettings()).toasterEnabled).toBe(true);
            expect(switchEl.getAttribute("aria-checked")).toBe("true");
        });
    });

    test("clicking advancedViewToggle label toggles and persists advancedView", async () => {
        const { queryClient, user } = renderApp(<AdvancedViewSettingsHarness />, {
            providers: "query",
            retry: false,
        });

        const switchEl = await screen.findByRole("switch");
        const label = screen.getByText(t("settings_advancedView_enable"));
        expect(switchEl.getAttribute("aria-checked")).toBe("false");

        await user.click(label);
        await waitFor(async () => {
            expect(queryClient.isMutating()).toBe(0);
            expect((await getSettings()).advancedView).toBe(true);
            expect(switchEl.getAttribute("aria-checked")).toBe("true");
        });

        await user.click(label);
        await waitFor(async () => {
            expect(queryClient.isMutating()).toBe(0);
            expect((await getSettings()).advancedView).toBe(false);
            expect(switchEl.getAttribute("aria-checked")).toBe("false");
        });
    });

    test("clicking hoverPreviewToggle label toggles and persists hoverPreviewEnabled", async () => {
        const { queryClient, user } = renderApp(<HoverPreviewSettingsHarness />, {
            providers: "query",
            retry: false,
        });

        const switchEl = await screen.findByRole("switch");
        const label = screen.getByText(t("settings_hoverPreview_enable"));
        expect(switchEl.getAttribute("aria-checked")).toBe("true");

        await user.click(label);
        await waitFor(async () => {
            expect(queryClient.isMutating()).toBe(0);
            expect((await getSettings()).hoverPreviewEnabled).toBe(false);
            expect(switchEl.getAttribute("aria-checked")).toBe("false");
        });

        await user.click(label);
        await waitFor(async () => {
            expect(queryClient.isMutating()).toBe(0);
            expect((await getSettings()).hoverPreviewEnabled).toBe(true);
            expect(switchEl.getAttribute("aria-checked")).toBe("true");
        });
    });

    test("clicking includeAudioToggle label toggles, persists includeAudio, and updates displayed sizes", async () => {
        await saveSettings({ advancedView: true });
        await setPopupIncludeAudio(true);

        const { queryClient, user } = renderApp(<FormatView estimate={vodEstimateWithAudio} />, {
            providers: "query",
            retry: false,
        });

        const switchEl = await screen.findByRole("switch");
        const label = screen.getByText(t("popup_includeAudio"));
        expect(switchEl.getAttribute("aria-checked")).toBe("true");
        expect(screen.getByText(/100 MB/)).toBeDefined();

        await user.click(label);
        await waitFor(async () => {
            expect(queryClient.isMutating()).toBe(0);
            expect(await getPopupIncludeAudio()).toBe(false);
            expect(switchEl.getAttribute("aria-checked")).toBe("false");
        });
        expect(screen.getByText(/60 MB/)).toBeDefined();

        await user.click(label);
        await waitFor(async () => {
            expect(queryClient.isMutating()).toBe(0);
            expect(await getPopupIncludeAudio()).toBe(true);
            expect(switchEl.getAttribute("aria-checked")).toBe("true");
        });
        expect(screen.getByText(/100 MB/)).toBeDefined();
    });

    test("reads and persists settings while offline", async () => {
        onlineManager.setOnline(false);

        const { queryClient, user } = renderApp(<ToasterSettingsHarness />, {
            providers: "query",
            retry: false,
        });

        const switchEl = await screen.findByRole("switch");
        const label = screen.getByText(t("settings_toaster_enable"));
        expect(switchEl.getAttribute("aria-checked")).toBe("true");

        await user.click(label);
        await waitFor(async () => {
            expect(queryClient.isMutating()).toBe(0);
            expect((await getSettings()).toasterEnabled).toBe(false);
            expect(switchEl.getAttribute("aria-checked")).toBe("false");
        });
    });

    test("DownloadTrackingSettings requests/removes downloads permission synchronously on click and tracks external events", async () => {
        type PermListener = (perms: chrome.permissions.Permissions) => void;
        let granted = false;
        let nextRequestResult = true;
        let inClickTurn = false;
        const requestedInClickTurn: boolean[] = [];
        const added = new Set<PermListener>();
        const removed = new Set<PermListener>();

        const onCaptureClick = () => {
            inClickTurn = true;
            queueMicrotask(() => {
                inClickTurn = false;
            });
        };
        document.addEventListener("click", onCaptureClick, true);

        const originalPermissions = chrome.permissions;
        Object.defineProperty(chrome, "permissions", {
            configurable: true,
            writable: true,
            value: {
                contains: async (p: chrome.permissions.Permissions) =>
                    Boolean(p.permissions?.includes("downloads")) && granted,
                request: async (p: chrome.permissions.Permissions) => {
                    requestedInClickTurn.push(inClickTurn);
                    if (!nextRequestResult || !p.permissions?.includes("downloads")) return false;
                    granted = true;
                    for (const cb of added) cb(p);
                    return true;
                },
                remove: async (p: chrome.permissions.Permissions) => {
                    if (!p.permissions?.includes("downloads")) return false;
                    granted = false;
                    for (const cb of removed) cb(p);
                    return true;
                },
                onAdded: {
                    addListener: (cb: PermListener) => added.add(cb),
                    removeListener: (cb: PermListener) => added.delete(cb),
                },
                onRemoved: {
                    addListener: (cb: PermListener) => removed.add(cb),
                    removeListener: (cb: PermListener) => removed.delete(cb),
                },
            },
        });
        spies.push({
            mockRestore: () => {
                document.removeEventListener("click", onCaptureClick, true);
                Object.defineProperty(chrome, "permissions", {
                    value: originalPermissions,
                    configurable: true,
                    writable: true,
                });
            },
        });

        const { queryClient, user } = renderApp(<DownloadTrackingSettings />, {
            providers: "query",
            retry: false,
        });

        const switchEl = await screen.findByRole("switch");
        const label = screen.getByText(t("settings_downloadTracking_enable"));
        await waitFor(() => {
            expect(switchEl.getAttribute("aria-disabled")).not.toBe("true");
            expect(switchEl.getAttribute("aria-checked")).toBe("false");
        });

        nextRequestResult = false;
        await user.click(label);
        await waitFor(() => {
            expect(queryClient.isMutating()).toBe(0);
            expect(switchEl.getAttribute("aria-checked")).toBe("false");
        });

        nextRequestResult = true;
        await user.click(label);
        await waitFor(() => {
            expect(queryClient.isMutating()).toBe(0);
            expect(requestedInClickTurn).toEqual([true, true]);
            expect(switchEl.getAttribute("aria-checked")).toBe("true");
        });

        await user.click(label);
        await waitFor(() => {
            expect(queryClient.isMutating()).toBe(0);
            expect(switchEl.getAttribute("aria-checked")).toBe("false");
        });

        granted = true;
        for (const cb of added) cb({ permissions: ["downloads"] });
        await waitFor(() => expect(switchEl.getAttribute("aria-checked")).toBe("true"));

        granted = false;
        for (const cb of removed) cb({ permissions: ["downloads"] });
        await waitFor(() => expect(switchEl.getAttribute("aria-checked")).toBe("false"));
    });
});
