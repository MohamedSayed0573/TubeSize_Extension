import { afterEach, describe, expect, spyOn, test } from "bun:test";

import type { MediaEstimate } from "@app-types/platforms.types";
import useSettings from "@hooks/useSettings";
import CONFIG from "@lib/constants";
import {
    getPopupIncludeAudio,
    getSettings,
    saveSettings,
    setPopupIncludeAudio,
} from "@lib/settings";
import FormatView from "@pages/popup/platforms/formatView";
import AdvancedViewSettings from "@pages/settings/advancedViewSettings";
import HoverPreviewSettings from "@pages/settings/hoverPreviewSettings";
import ToasterSettings from "@pages/settings/toasterSettings";
import { fakeBrowser } from "@webext-core/fake-browser";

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
        for (const spy of spies.splice(0)) {
            spy.mockRestore();
        }
    });

    test("clicking toasterThresholdToggle label toggles, disables while pending, and persists toasterEnabled", async () => {
        const { container, queryClient, user } = renderApp(<ToasterSettingsHarness />, {
            providers: "query",
            retry: false,
        });

        const switchEl = await screen.findByRole("switch");
        const label = container.querySelector<HTMLLabelElement>(
            'label[for="toasterThresholdToggle"]',
        );
        expect(label).not.toBeNull();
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

        await user.click(label!);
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

        await user.click(label!);
        await waitFor(async () => {
            expect(queryClient.isMutating()).toBe(0);
            expect((await getSettings()).toasterEnabled).toBe(true);
            expect(switchEl.getAttribute("aria-checked")).toBe("true");
        });
    });

    test("toasterThreshold slider supports values up to 3000 MB/hr and persists changes", async () => {
        await saveSettings({ toasterEnabled: true, toasterThreshold: 2500 });

        const { container, queryClient, user } = renderApp(<ToasterSettingsHarness />, {
            providers: "query",
            retry: false,
        });

        await screen.findByRole("switch");
        const slider = container.querySelector<HTMLInputElement>('input[type="range"]');
        expect(slider).not.toBeNull();
        expect(slider!.min).toBe(String(CONFIG.TOASTER_THRESHOLD_MIN));
        expect(slider!.max).toBe(String(CONFIG.TOASTER_THRESHOLD_MAX));
        expect(slider!.step).toBe(String(CONFIG.TOASTER_THRESHOLD_STEP));
        expect(slider!.value).toBe("2500");

        await user.click(slider!);
        await user.keyboard("{ArrowRight}");
        await waitFor(async () => {
            expect(queryClient.isMutating()).toBe(0);
            expect((await getSettings()).toasterThreshold).toBe(
                2500 + CONFIG.TOASTER_THRESHOLD_STEP,
            );
            expect(slider!.value).toBe(String(2500 + CONFIG.TOASTER_THRESHOLD_STEP));
        });

        await user.keyboard("{End}");
        await waitFor(async () => {
            expect(queryClient.isMutating()).toBe(0);
            expect((await getSettings()).toasterThreshold).toBe(CONFIG.TOASTER_THRESHOLD_MAX);
            expect(slider!.value).toBe(String(CONFIG.TOASTER_THRESHOLD_MAX));
        });
    });

    test("clicking advancedViewToggle label toggles and persists advancedView", async () => {
        const { container, queryClient, user } = renderApp(<AdvancedViewSettingsHarness />, {
            providers: "query",
            retry: false,
        });

        const switchEl = await screen.findByRole("switch");
        const label = container.querySelector<HTMLLabelElement>('label[for="advancedViewToggle"]');
        expect(label).not.toBeNull();
        expect(switchEl.getAttribute("aria-checked")).toBe("false");

        await user.click(label!);
        await waitFor(async () => {
            expect(queryClient.isMutating()).toBe(0);
            expect((await getSettings()).advancedView).toBe(true);
            expect(switchEl.getAttribute("aria-checked")).toBe("true");
        });

        await user.click(label!);
        await waitFor(async () => {
            expect(queryClient.isMutating()).toBe(0);
            expect((await getSettings()).advancedView).toBe(false);
            expect(switchEl.getAttribute("aria-checked")).toBe("false");
        });
    });

    test("clicking hoverPreviewToggle label toggles and persists hoverPreviewEnabled", async () => {
        const { container, queryClient, user } = renderApp(<HoverPreviewSettingsHarness />, {
            providers: "query",
            retry: false,
        });

        const switchEl = await screen.findByRole("switch");
        const label = container.querySelector<HTMLLabelElement>('label[for="hoverPreviewToggle"]');
        expect(label).not.toBeNull();
        expect(switchEl.getAttribute("aria-checked")).toBe("true");

        await user.click(label!);
        await waitFor(async () => {
            expect(queryClient.isMutating()).toBe(0);
            expect((await getSettings()).hoverPreviewEnabled).toBe(false);
            expect(switchEl.getAttribute("aria-checked")).toBe("false");
        });

        await user.click(label!);
        await waitFor(async () => {
            expect(queryClient.isMutating()).toBe(0);
            expect((await getSettings()).hoverPreviewEnabled).toBe(true);
            expect(switchEl.getAttribute("aria-checked")).toBe("true");
        });
    });

    test("clicking includeAudioToggle label toggles, persists includeAudio, and updates displayed sizes", async () => {
        await saveSettings({ advancedView: true });
        await setPopupIncludeAudio(true);

        const { container, queryClient, user } = renderApp(
            <FormatView estimate={vodEstimateWithAudio} />,
            { providers: "query", retry: false },
        );

        const switchEl = await screen.findByRole("switch");
        const label = container.querySelector<HTMLLabelElement>('label[for="includeAudioToggle"]');
        expect(label).not.toBeNull();
        expect(switchEl.getAttribute("aria-checked")).toBe("true");
        expect(screen.getByText(/100 MB/)).toBeDefined();

        await user.click(label!);
        await waitFor(async () => {
            expect(queryClient.isMutating()).toBe(0);
            expect(await getPopupIncludeAudio()).toBe(false);
            expect(switchEl.getAttribute("aria-checked")).toBe("false");
        });
        expect(screen.getByText(/60 MB/)).toBeDefined();

        await user.click(label!);
        await waitFor(async () => {
            expect(queryClient.isMutating()).toBe(0);
            expect(await getPopupIncludeAudio()).toBe(true);
            expect(switchEl.getAttribute("aria-checked")).toBe("true");
        });
        expect(screen.getByText(/100 MB/)).toBeDefined();
    });
});
