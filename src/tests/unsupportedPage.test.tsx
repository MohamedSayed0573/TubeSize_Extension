import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import UnsupportedPage from "@pages/popup/unsupportedPage";

import { clearDatabaseData } from "@/db";
import { setLanguage } from "@/i18n/language";

import { renderApp, screen } from "./render";

describe("popup UnsupportedPage empty state", () => {
    const cleanups: Array<() => void> = [];

    beforeEach(async () => {
        await setLanguage("en");
        await clearDatabaseData();

        const tabsSpy = spyOn(globalThis.chrome.tabs, "query").mockImplementation((async () => [
            { id: 1, url: "https://example.com/", active: true },
        ]) as unknown as typeof chrome.tabs.query);
        cleanups.push(() => tabsSpy.mockRestore());
    });

    afterEach(async () => {
        while (cleanups.length > 0) cleanups.pop()?.();
        await setLanguage("en");
        await clearDatabaseData();
    });

    test("renders borderless centered empty state with tracking status in English", async () => {
        renderApp(<UnsupportedPage />);

        expect(await screen.findByText("Size estimates unavailable")).toBeInTheDocument();
        expect(
            screen.getByText("Open a YouTube, Twitch, or Kick video to see estimated data usage."),
        ).toBeInTheDocument();
        expect(screen.getByText("Usage tracking is enabled.")).toBeInTheDocument();
    });

    test("renders localized Arabic copy in RTL", async () => {
        await setLanguage("ar");
        renderApp(<UnsupportedPage />);

        expect(document.documentElement).toHaveAttribute("dir", "rtl");
        expect(await screen.findByText("تقديرات الحجم غير متاحة")).toBeInTheDocument();
        expect(screen.getByText("تتبع الاستهلاك مفعّل.")).toBeInTheDocument();
    });
});
