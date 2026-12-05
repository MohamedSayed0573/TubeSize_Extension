import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { toOrigin } from "@lib/domain";
import { getTrackingPolicy, saveTrackingPolicy } from "@lib/trackingPolicy";
import { TrackingStatusBar } from "@pages/popup/trackingStatusBar";
import TrackingSettings from "@pages/settings/trackingSettings";
import { onlineManager } from "@tanstack/react-query";
import { fakeBrowser } from "@webext-core/fake-browser";

import { ACTIVE_BADGE_COLOR, PAUSED_BADGE_COLOR, PAUSED_BADGE_TEXT } from "@/badge";
import { addSiteUsage, clearDatabaseData } from "@/db";
import { setLanguage } from "@/i18n/language";
import { t } from "@/i18n/t";

import { renderApp, screen, waitFor } from "../render";

describe("TrackingStatusBar", () => {
    beforeEach(async () => {
        await setLanguage("en");
        await clearDatabaseData();
    });

    afterEach(async () => {
        onlineManager.setOnline(true);
        await setLanguage("en");
        await clearDatabaseData();
    });

    test("pauses and resumes tracking with one click and updates toolbar badge", async () => {
        await addSiteUsage({ [toOrigin("https://www.youtube.com")!]: 2_000_000 });
        const badgeColorSpy = spyOn(chrome.action, "setBadgeBackgroundColor");

        try {
            const { user } = renderApp(
                <TrackingStatusBar tabUrl="https://www.example.com/article" />,
                { providers: "query", retry: false },
            );

            expect(await screen.findByText(t("popup_tracking_active"))).toBeInTheDocument();

            await user.click(screen.getByRole("button", { name: t("popup_tracking_pauseAria") }));
            await waitFor(async () => {
                expect((await getTrackingPolicy()).trackingEnabled).toBe(false);
                expect(screen.getByText(t("popup_tracking_paused"))).toBeInTheDocument();
                expect(await fakeBrowser.action.getBadgeText({})).toBe(PAUSED_BADGE_TEXT);
                expect(badgeColorSpy).toHaveBeenLastCalledWith({
                    tabId: undefined,
                    color: PAUSED_BADGE_COLOR,
                });
            });

            await user.click(screen.getByRole("button", { name: t("popup_tracking_resumeAria") }));
            await waitFor(async () => {
                expect((await getTrackingPolicy()).trackingEnabled).toBe(true);
                expect(screen.getByText(t("popup_tracking_active"))).toBeInTheDocument();
                expect(await fakeBrowser.action.getBadgeText({})).toBe("2M");
                expect(badgeColorSpy).toHaveBeenLastCalledWith({
                    tabId: undefined,
                    color: ACTIVE_BADGE_COLOR,
                });
            });
        } finally {
            badgeColorSpy.mockRestore();
        }
    });

    test("excludes current site from popup, re-includes it, and renders Arabic RTL", async () => {
        const { user, unmount } = renderApp(
            <TrackingStatusBar tabUrl="https://www.example.com/news" />,
            { providers: "query", retry: false },
        );

        await user.click(
            await screen.findByRole("button", {
                name: t("popup_tracking_excludeSiteAria", ["example.com"]),
            }),
        );
        await waitFor(async () => {
            expect((await getTrackingPolicy()).excludedSites).toEqual(["example.com"]);
            expect(screen.getByText(t("popup_tracking_siteExcluded"))).toHaveAttribute(
                "title",
                t("popup_tracking_excludedRuleTitle", ["example.com"]),
            );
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

        unmount();
        await saveTrackingPolicy({ excludedSites: ["example.com"] });
        await setLanguage("ar");
        renderApp(<TrackingStatusBar tabUrl="https://www.example.com/news" />);

        expect(document.documentElement).toHaveAttribute("dir", "rtl");
        expect(await screen.findByText("الموقع مستثنى")).toBeInTheDocument();
    });
});

describe("TrackingSettings", () => {
    beforeEach(async () => {
        await setLanguage("en");
    });

    afterEach(async () => {
        onlineManager.setOnline(true);
        await setLanguage("en");
    });

    test("toggles tracking, validates and manages excluded domains, and works offline", async () => {
        onlineManager.setOnline(false);

        const { user } = renderApp(<TrackingSettings />, { providers: "query", retry: false });

        const trackingSwitch = await screen.findByRole("switch");
        expect(trackingSwitch).toHaveAttribute("aria-checked", "true");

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
            expect(screen.queryByText("example.com")).not.toBeInTheDocument();
        });
    });
});
