import { afterEach, describe, expect, test } from "bun:test";

import { storage } from "@wxt-dev/storage";

import { getLanguage, initializeLanguage, setLanguage } from "@/i18n/language";
import { t } from "@/i18n/t";

import { renderApp, screen } from "../render";

function Greeting() {
    return <p>{t("toast_ok")}</p>;
}

afterEach(async () => {
    await setLanguage("en");
});

describe("live language switching", () => {
    test("re-renders open UI in the new language and direction when sync:language changes elsewhere", async () => {
        await storage.setItem("sync:language", "en");
        await initializeLanguage();
        renderApp(<Greeting />);

        expect(screen.getByText("OK")).toBeInTheDocument();
        expect(document.documentElement).toHaveAttribute("dir", "ltr");
        // Let the page settle like a long-open tab before the preference changes.
        await new Promise((resolve) => setTimeout(resolve, 50));

        // Another extension page (e.g. the popup's Settings) writes the preference.
        await storage.setItem("sync:language", "ar");

        expect(await screen.findByText("حسنًا")).toBeInTheDocument();
        expect(document.documentElement).toHaveAttribute("dir", "rtl");
        expect(document.documentElement).toHaveAttribute("lang", "ar");
        expect(getLanguage()).toBe("ar");
    });
});
