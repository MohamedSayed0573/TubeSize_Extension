import { afterEach, describe, expect, test } from "bun:test";

import type { MediaEstimate } from "@app-types/platforms.types";
import FormatView from "@pages/popup/platforms/formatView";
import DownloadTrackingSettings from "@pages/settings/downloadTrackingSettings";
import Settings from "@pages/settings/settings";
import ToasterSettings from "@pages/settings/toasterSettings";
import { setTrackingEnabled } from "@shared/domain/trackingPolicy";
import { getSettings, saveSettings } from "@shared/extension/settings";
import { onlineManager } from "@tanstack/react-query";

import { t } from "@/i18n/t";
import { getPopupPrefs, savePopupPrefs } from "@/ui/popupPrefs";

import { renderApp, screen, waitFor } from "../render";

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

    test("clicking toasterThresholdToggle label toggles and persists toasterEnabled", async () => {
        const { queryClient, user } = renderApp(<ToasterSettings />, {
            providers: "query",
            retry: false,
        });

        const switchEl = await screen.findByRole("switch", {
            name: t("settings_toaster_enable"),
        });
        const label = screen.getByText(t("settings_toaster_enable"));
        expect(switchEl).toBeChecked();

        await user.click(label);
        await waitFor(() => {
            expect(switchEl).not.toBeChecked();
        });
        expect(queryClient.isMutating()).toBe(0);
        expect((await getSettings()).toasterEnabled).toBe(false);

        await user.click(label);
        await waitFor(() => {
            expect(switchEl).toBeChecked();
        });
        expect(queryClient.isMutating()).toBe(0);
        expect((await getSettings()).toasterEnabled).toBe(true);
    });

    test("ToasterSettings stays synced when toasterEnabled or toasterThreshold changes externally", async () => {
        renderApp(<ToasterSettings />, {
            providers: "query",
            retry: false,
        });

        const switchEl = await screen.findByRole("switch", {
            name: t("settings_toaster_enable"),
        });
        expect(switchEl).toBeChecked();
        expect(screen.getByText(t("settings_toaster_limitValue", [600]))).toBeInTheDocument();

        await saveSettings({ toasterEnabled: false, toasterThreshold: 800 });

        await waitFor(() => {
            expect(switchEl).not.toBeChecked();
            expect(screen.getByText(t("settings_toaster_limitValue", [800]))).toBeInTheDocument();
        });
    });

    function installNoopPermissions() {
        const originalPermissions = chrome.permissions;
        Object.defineProperty(chrome, "permissions", {
            configurable: true,
            writable: true,
            value: {
                contains: async () => false,
                request: async () => false,
                remove: async () => false,
                onAdded: { addListener: () => {}, removeListener: () => {} },
                onRemoved: { addListener: () => {}, removeListener: () => {} },
            },
        });
        spies.push({
            mockRestore: () => {
                Object.defineProperty(chrome, "permissions", {
                    value: originalPermissions,
                    configurable: true,
                    writable: true,
                });
            },
        });
    }

    test("clicking advancedViewToggle and hoverPreviewToggle labels toggles and persists settings", async () => {
        installNoopPermissions();
        const { queryClient, user } = renderApp(<Settings />, {
            retry: false,
        });

        const advancedSwitch = await screen.findByRole("switch", {
            name: t("settings_advancedView_enable"),
        });
        expect(advancedSwitch).not.toBeChecked();

        await user.click(screen.getByText(t("settings_advancedView_enable")));
        await waitFor(() => {
            expect(advancedSwitch).toBeChecked();
        });
        expect(queryClient.isMutating()).toBe(0);
        expect((await getSettings()).advancedView).toBe(true);

        const hoverSwitch = screen.getByRole("switch", {
            name: t("settings_hoverPreview_enable"),
        });
        expect(hoverSwitch).toBeChecked();

        await user.click(screen.getByText(t("settings_hoverPreview_enable")));
        await waitFor(() => {
            expect(hoverSwitch).not.toBeChecked();
        });
        expect(queryClient.isMutating()).toBe(0);
        expect((await getSettings()).hoverPreviewEnabled).toBe(false);
    });

    test("clicking includeAudioToggle label toggles, persists includeAudio, and updates displayed sizes", async () => {
        await saveSettings({ advancedView: true });
        await savePopupPrefs({ includeAudio: true });

        const { queryClient, user } = renderApp(<FormatView estimate={vodEstimateWithAudio} />, {
            providers: "query",
            retry: false,
        });

        const switchEl = await screen.findByRole("switch", { name: t("popup_includeAudio") });
        const label = screen.getByText(t("popup_includeAudio"));
        expect(switchEl).toBeChecked();
        expect(screen.getByText(/100 MB/)).toBeInTheDocument();

        await user.click(label);
        await waitFor(() => {
            expect(switchEl).not.toBeChecked();
        });
        expect(queryClient.isMutating()).toBe(0);
        expect((await getPopupPrefs()).includeAudio).toBe(false);
        expect(screen.getByText(/60 MB/)).toBeInTheDocument();

        await user.click(label);
        await waitFor(() => {
            expect(switchEl).toBeChecked();
        });
        expect(queryClient.isMutating()).toBe(0);
        expect((await getPopupPrefs()).includeAudio).toBe(true);
        expect(screen.getByText(/100 MB/)).toBeInTheDocument();
    });

    test("reads and persists settings while offline", async () => {
        onlineManager.setOnline(false);

        const { queryClient, user } = renderApp(<ToasterSettings />, {
            providers: "query",
            retry: false,
        });

        const switchEl = await screen.findByRole("switch", {
            name: t("settings_toaster_enable"),
        });
        const label = screen.getByText(t("settings_toaster_enable"));
        expect(switchEl).toBeChecked();

        await user.click(label);
        await waitFor(() => {
            expect(switchEl).not.toBeChecked();
        });
        expect(queryClient.isMutating()).toBe(0);
        expect((await getSettings()).toasterEnabled).toBe(false);
    });

    test("DownloadTrackingSettings is disabled while Track usage is off", async () => {
        installNoopPermissions();
        await setTrackingEnabled(false);
        renderApp(<DownloadTrackingSettings />, { providers: "query", retry: false });

        const switchEl = await screen.findByRole("switch", {
            name: t("settings_downloadTracking_enable"),
        });
        await waitFor(() => {
            expect(switchEl).toHaveAttribute("aria-disabled", "true");
        });

        await setTrackingEnabled(true);
        await waitFor(() => {
            expect(switchEl).not.toHaveAttribute("aria-disabled", "true");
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

        const switchEl = await screen.findByRole("switch", {
            name: t("settings_downloadTracking_enable"),
        });
        const label = screen.getByText(t("settings_downloadTracking_enable"));
        await waitFor(() => {
            expect(switchEl).not.toHaveAttribute("aria-disabled", "true");
        });
        expect(switchEl).not.toBeChecked();

        nextRequestResult = false;
        await user.click(label);
        await waitFor(() => {
            expect(requestedInClickTurn).toEqual([true]);
        });
        await waitFor(() => {
            expect(queryClient.isMutating()).toBe(0);
        });
        expect(switchEl).not.toBeChecked();

        nextRequestResult = true;
        await user.click(label);
        await waitFor(() => {
            expect(switchEl).toBeChecked();
        });
        expect(queryClient.isMutating()).toBe(0);
        expect(requestedInClickTurn).toEqual([true, true]);

        await user.click(label);
        await waitFor(() => {
            expect(switchEl).not.toBeChecked();
        });
        expect(queryClient.isMutating()).toBe(0);

        granted = true;
        for (const cb of added) cb({ permissions: ["downloads"] });
        await waitFor(() => expect(switchEl).toBeChecked());

        granted = false;
        for (const cb of removed) cb({ permissions: ["downloads"] });
        await waitFor(() => expect(switchEl).not.toBeChecked());
    });

    test("Settings footer renders GitHub, Support, and Rate TubeSize links", async () => {
        installNoopPermissions();

        renderApp(<Settings />, {
            retry: false,
        });

        const rateLink = await screen.findByRole("link", { name: /Rate TubeSize/ });
        expect(rateLink).toHaveAttribute(
            "href",
            "https://chromewebstore.google.com/detail/tubesize/bdpkcpbkonollfbgcnkknkjdbfpacnoi",
        );
        expect(rateLink).toHaveAttribute("target", "_blank");
        expect(rateLink).toHaveAttribute("rel", "noreferrer");
        expect(screen.getByAltText("Chrome Web Store")).toHaveAttribute(
            "src",
            "icons/chrome-web-store.svg",
        );
        expect(screen.getByRole("link", { name: /GitHub/ })).toBeInTheDocument();
        expect(screen.getByRole("link", { name: /Support Me/ })).toBeInTheDocument();
    });
});
