import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import useSettings from "@hooks/useSettings";
import { toOrigin } from "@lib/domain";
import { getSettings, saveSettings } from "@lib/settings";
import { parseExcludedSite } from "@lib/trackingPolicy";
import { TrackingStatusBar } from "@pages/popup/trackingStatusBar";
import TrackingSettings from "@pages/settings/trackingSettings";
import { onlineManager } from "@tanstack/react-query";
import { fakeBrowser } from "@webext-core/fake-browser";

import { ACTIVE_BADGE_COLOR, PAUSED_BADGE_COLOR, PAUSED_BADGE_TEXT } from "@/badge";
import { addSiteUsage, clearDatabaseData } from "@/db";
import { setLanguage } from "@/i18n/language";
import { t } from "@/i18n/t";

import { renderApp, screen, waitFor } from "./render";

function TrackingSettingsHarness() {
    const { query } = useSettings();
    if (!query.data) return null;
    return <TrackingSettings settingsState={query.data} />;
}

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
        const yt = toOrigin("https://www.youtube.com")!;
        await addSiteUsage({ [yt]: 2_000_000 });
        const badgeColorSpy = spyOn(chrome.action, "setBadgeBackgroundColor");

        try {
            const { user } = renderApp(
                <TrackingStatusBar tabUrl="https://www.example.com/article" />,
                {
                    providers: "query",
                    retry: false,
                },
            );

            expect(await screen.findByText(t("popup_tracking_active"))).toBeInTheDocument();

            await user.click(screen.getByRole("button", { name: t("popup_tracking_pauseAria") }));

            await waitFor(async () => {
                expect((await getSettings()).trackingEnabled).toBe(false);
                expect(screen.getByText(t("popup_tracking_paused"))).toBeInTheDocument();
                expect(await fakeBrowser.action.getBadgeText({})).toBe(PAUSED_BADGE_TEXT);
                expect(badgeColorSpy).toHaveBeenLastCalledWith({
                    tabId: undefined,
                    color: PAUSED_BADGE_COLOR,
                });
            });

            await user.click(screen.getByRole("button", { name: t("popup_tracking_resumeAria") }));

            await waitFor(async () => {
                expect((await getSettings()).trackingEnabled).toBe(true);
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

    test("excludes current site from popup and re-includes it cleanly", async () => {
        const { user } = renderApp(<TrackingStatusBar tabUrl="https://www.example.com/news" />, {
            providers: "query",
            retry: false,
        });

        const excludeBtn = await screen.findByRole("button", {
            name: t("popup_tracking_excludeSiteAria", ["example.com"]),
        });
        await user.click(excludeBtn);

        await waitFor(async () => {
            expect((await getSettings()).excludedSites).toEqual([
                parseExcludedSite("example.com")!,
            ]);
            expect(screen.getByText(t("popup_tracking_siteExcluded"))).toBeInTheDocument();
        });

        const statusLabel = screen.getByText(t("popup_tracking_siteExcluded"));
        expect(statusLabel).toHaveAttribute(
            "title",
            t("popup_tracking_excludedRuleTitle", ["example.com"]),
        );

        const includeBtn = screen.getByRole("button", {
            name: t("popup_tracking_includeSiteAria", ["example.com"]),
        });
        await user.click(includeBtn);

        await waitFor(async () => {
            expect((await getSettings()).excludedSites).toEqual([]);
            expect(screen.getByText(t("popup_tracking_active"))).toBeInTheDocument();
        });
    });

    test("shows local address excluded state and renders localized Arabic copy in RTL", async () => {
        await saveSettings({ excludeLocalAddresses: true });

        const { unmount } = renderApp(<TrackingStatusBar tabUrl="http://localhost:3000/app" />, {
            providers: "query",
            retry: false,
        });

        expect(await screen.findByText(t("popup_tracking_localExcluded"))).toBeInTheDocument();
        expect(
            screen.queryByRole("button", {
                name: t("popup_tracking_excludeSiteAria", ["localhost"]),
            }),
        ).not.toBeInTheDocument();

        unmount();
        await setLanguage("ar");
        renderApp(<TrackingStatusBar tabUrl="http://localhost:3000/app" />);

        expect(document.documentElement).toHaveAttribute("dir", "rtl");
        expect(await screen.findByText("العنوان المحلي مستثنى")).toBeInTheDocument();
        expect(
            screen.getByRole("button", { name: "إيقاف تتبّع الاستهلاك مؤقتًا" }),
        ).toBeInTheDocument();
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

    test("toggles tracking and local exclusion switches, manages excluded sites, and validates errors", async () => {
        const { user } = renderApp(<TrackingSettingsHarness />, {
            providers: "query",
            retry: false,
        });

        const trackingLabel = await screen.findByText(t("settings_tracking_enable"));
        const localLabel = screen.getByText(t("settings_tracking_excludeLocal"));
        const switches = screen.getAllByRole("switch");
        expect(switches[0]).toHaveAttribute("aria-checked", "true");
        expect(switches[1]).toHaveAttribute("aria-checked", "false");

        await user.click(trackingLabel);
        await waitFor(async () => {
            expect((await getSettings()).trackingEnabled).toBe(false);
            expect(switches[0]).toHaveAttribute("aria-checked", "false");
        });

        await user.click(localLabel);
        await waitFor(async () => {
            expect((await getSettings()).excludeLocalAddresses).toBe(true);
            expect(switches[1]).toHaveAttribute("aria-checked", "true");
        });

        const input = screen.getByLabelText(t("settings_tracking_excludedSites_label"));
        const addBtn = screen.getByRole("button", {
            name: t("settings_tracking_excludedSites_add"),
        });

        await user.type(input, "999.999.999.999");
        await user.click(addBtn);
        expect(screen.getByRole("alert")).toHaveTextContent(
            t("settings_tracking_excludedSites_errorInvalid"),
        );

        await user.clear(input);
        await user.type(input, "*.Example.COM");
        await user.click(addBtn);
        await waitFor(async () => {
            expect((await getSettings()).excludedSites).toEqual([
                parseExcludedSite("example.com")!,
            ]);
            expect(input).toHaveValue("");
        });

        await user.type(input, "https://drive.google.com/drive/u/0");
        await user.click(addBtn);
        await waitFor(() => {
            expect(screen.getByText("drive.google.com")).toBeInTheDocument();
        });

        await user.type(input, "192.168.1.55/24");
        await user.click(addBtn);
        await waitFor(() => {
            expect(screen.getByText("192.168.1.0/24")).toBeInTheDocument();
        });

        await user.type(input, "[[::1]:8080");
        await user.click(addBtn);
        await waitFor(() => {
            expect(screen.getByText("::1")).toBeInTheDocument();
        });

        await user.type(input, "example.com");
        await user.click(addBtn);
        expect(screen.getByRole("alert")).toHaveTextContent(
            t("settings_tracking_excludedSites_errorDuplicate", ["example.com"]),
        );

        await user.click(
            screen.getByRole("button", {
                name: t("settings_tracking_excludedSites_removeAria", ["192.168.1.0/24"]),
            }),
        );
        await waitFor(async () => {
            expect((await getSettings()).excludedSites).toEqual([
                parseExcludedSite("example.com")!,
                parseExcludedSite("drive.google.com")!,
                parseExcludedSite("::1")!,
            ]);
            expect(screen.queryByText("192.168.1.0/24")).not.toBeInTheDocument();
        });
    });

    test("persists tracking changes while offline", async () => {
        onlineManager.setOnline(false);

        const { user } = renderApp(<TrackingSettingsHarness />, {
            providers: "query",
            retry: false,
        });

        const input = await screen.findByLabelText(t("settings_tracking_excludedSites_label"));
        await user.type(input, "localhost");
        await user.click(
            screen.getByRole("button", { name: t("settings_tracking_excludedSites_add") }),
        );

        await waitFor(async () => {
            expect((await getSettings()).excludedSites).toEqual([parseExcludedSite("localhost")!]);
        });
    });
});
