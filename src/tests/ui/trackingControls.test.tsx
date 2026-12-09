import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { TrackingStatusBar } from "@pages/popup/trackingStatusBar";
import TrackingSettings from "@pages/settings/trackingSettings";
import { getTrackingEnabled, setTrackingEnabled } from "@shared/domain/trackingPolicy";

import { setLanguage } from "@/i18n/language";
import { t } from "@/i18n/t";

import { renderApp, screen, waitFor } from "../render";

describe("tracking UI controls", () => {
    beforeEach(async () => {
        await setLanguage("en");
    });

    afterEach(async () => {
        await setLanguage("en");
    });

    test("TrackingStatusBar pauses and resumes tracking", async () => {
        const { user } = renderApp(<TrackingStatusBar />, { providers: "query", retry: false });

        expect(await screen.findByText(t("popup_tracking_active"))).toBeInTheDocument();

        await user.click(screen.getByRole("button", { name: t("popup_tracking_pauseAria") }));
        await waitFor(async () => {
            expect(await getTrackingEnabled()).toBe(false);
            expect(screen.getByText(t("popup_tracking_paused"))).toBeInTheDocument();
        });

        await user.click(screen.getByRole("button", { name: t("popup_tracking_resumeAria") }));
        await waitFor(async () => {
            expect(await getTrackingEnabled()).toBe(true);
            expect(screen.getByText(t("popup_tracking_active"))).toBeInTheDocument();
        });
    });

    test("TrackingSettings toggles trackingEnabled", async () => {
        const { user } = renderApp(<TrackingSettings />, { providers: "query", retry: false });

        const trackingSwitch = await screen.findByRole("switch");
        expect(trackingSwitch).toHaveAttribute("aria-checked", "true");

        await user.click(screen.getByText(t("settings_tracking_enable")));
        await waitFor(async () => {
            expect(await getTrackingEnabled()).toBe(false);
            expect(trackingSwitch).toHaveAttribute("aria-checked", "false");
        });
    });

    test("TrackingSettings updates when trackingEnabled changes externally", async () => {
        renderApp(<TrackingSettings />, { providers: "query", retry: false });

        const trackingSwitch = await screen.findByRole("switch");
        expect(trackingSwitch).toHaveAttribute("aria-checked", "true");

        await setTrackingEnabled(false);
        await waitFor(() => {
            expect(trackingSwitch).toHaveAttribute("aria-checked", "false");
        });
    });
});
