import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { getTrackingPolicy } from "@lib/trackingPolicy";
import { TrackingStatusBar } from "@pages/popup/trackingStatusBar";
import TrackingSettings from "@pages/settings/trackingSettings";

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

    test("TrackingStatusBar pauses/resumes and excludes/re-includes the active domain", async () => {
        const { user } = renderApp(<TrackingStatusBar tabUrl="https://www.example.com/news" />, {
            providers: "query",
            retry: false,
        });

        expect(await screen.findByText(t("popup_tracking_active"))).toBeInTheDocument();

        await user.click(screen.getByRole("button", { name: t("popup_tracking_pauseAria") }));
        await waitFor(async () => {
            expect((await getTrackingPolicy()).trackingEnabled).toBe(false);
            expect(screen.getByText(t("popup_tracking_paused"))).toBeInTheDocument();
        });

        await user.click(screen.getByRole("button", { name: t("popup_tracking_resumeAria") }));
        await waitFor(async () => {
            expect((await getTrackingPolicy()).trackingEnabled).toBe(true);
            expect(screen.getByText(t("popup_tracking_active"))).toBeInTheDocument();
        });

        await user.click(
            screen.getByRole("button", {
                name: t("popup_tracking_excludeSiteAria", ["example.com"]),
            }),
        );
        await waitFor(async () => {
            expect((await getTrackingPolicy()).excludedSites).toEqual(["example.com"]);
            expect(screen.getByText(t("popup_tracking_siteExcluded"))).toBeInTheDocument();
        });

        await user.click(
            screen.getByRole("button", {
                name: t("popup_tracking_includeSiteAria", ["example.com"]),
            }),
        );
        await waitFor(async () => {
            expect((await getTrackingPolicy()).excludedSites).toEqual([]);
            expect(screen.getByText(t("popup_tracking_active"))).toBeInTheDocument();
        });
    });

    test("TrackingSettings toggles tracking and validates, adds, and removes excluded domains", async () => {
        const { user } = renderApp(<TrackingSettings />, { providers: "query", retry: false });

        const trackingSwitch = await screen.findByRole("switch");
        await user.click(screen.getByText(t("settings_tracking_enable")));
        await waitFor(async () => {
            expect((await getTrackingPolicy()).trackingEnabled).toBe(false);
            expect(trackingSwitch).toHaveAttribute("aria-checked", "false");
        });

        const input = screen.getByLabelText(t("settings_tracking_excludedSites_label"));
        const addBtn = screen.getByRole("button", {
            name: t("settings_tracking_excludedSites_add"),
        });

        await user.type(input, "not a domain");
        await user.click(addBtn);
        expect(screen.getByRole("alert")).toHaveTextContent(
            t("settings_tracking_excludedSites_errorInvalid"),
        );

        await user.clear(input);
        await user.type(input, "*.Example.COM");
        await user.click(addBtn);
        await waitFor(async () => {
            expect((await getTrackingPolicy()).excludedSites).toEqual(["example.com"]);
            expect(input).toHaveValue("");
        });

        await user.type(input, "example.com");
        await user.click(addBtn);
        expect(screen.getByRole("alert")).toHaveTextContent(
            t("settings_tracking_excludedSites_errorDuplicate", ["example.com"]),
        );

        await user.click(
            screen.getByRole("button", {
                name: t("settings_tracking_excludedSites_removeAria", ["example.com"]),
            }),
        );
        await waitFor(async () => {
            expect((await getTrackingPolicy()).excludedSites).toEqual([]);
        });
    });
});
