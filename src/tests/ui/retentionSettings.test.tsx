import { beforeEach, describe, expect, spyOn, test } from "bun:test";

import RetentionSettings from "@pages/settings/retentionSettings";
import { getRetentionDays, setRetentionDays } from "@shared/domain/retentionPolicy";
import { fakeBrowser } from "@webext-core/fake-browser";

import { setLanguage } from "@/i18n/language";
import { t } from "@/i18n/t";

import { renderApp, screen, waitFor } from "../render";

const NEVER = t("settings_retention_never");
const afterDays = (days: number) => t("settings_retention_days", [days]);

async function renderSettings() {
    const { user } = renderApp(<RetentionSettings />, { providers: "query", retry: false });
    const select = await screen.findByRole("combobox", { name: t("settings_retention_label") });
    const choose = async (option: string) => {
        await user.click(select);
        await user.click(await screen.findByRole("option", { name: option }));
    };
    return { user, select, choose };
}

describe("retention setting", () => {
    beforeEach(async () => {
        await setLanguage("en");
    });

    test("is off until a period is chosen and confirmed", async () => {
        const { user, select, choose } = await renderSettings();
        expect(select).toHaveTextContent(NEVER);

        await choose(afterDays(90));
        expect(await screen.findByRole("alertdialog")).toHaveTextContent(
            t("settings_retention_warning", [90]),
        );
        expect(await getRetentionDays()).toBeNull();

        await user.click(screen.getByRole("button", { name: t("common_delete") }));
        await waitFor(() => {
            expect(select).toHaveTextContent(afterDays(90));
        });
        expect(await getRetentionDays()).toBe(90);
    });

    test("cancelling the warning leaves the setting unchanged", async () => {
        await setRetentionDays(365);
        const { user, select, choose } = await renderSettings();

        await choose(afterDays(180));
        await user.click(await screen.findByRole("button", { name: t("common_cancel") }));

        await waitFor(() => {
            expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
        });
        expect(select).toHaveTextContent(afterDays(365));
        expect(await getRetentionDays()).toBe(365);
    });

    test.each([
        { option: afterDays(365), saved: 365 },
        { option: NEVER, saved: null },
    ])("changing 90 days to $option saves without a warning", async ({ option, saved }) => {
        await setRetentionDays(90);
        const { select, choose } = await renderSettings();

        await choose(option);

        await waitFor(() => {
            expect(select).toHaveTextContent(option);
        });
        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
        expect(await getRetentionDays()).toBe(saved);
    });

    test("a period chosen while Never is still saving is not saved without a warning", async () => {
        await setRetentionDays(90);
        const { select, choose } = await renderSettings();
        const { promise: released, resolve: release } = Promise.withResolvers<void>();
        const removeNow = fakeBrowser.storage.local.remove.bind(fakeBrowser.storage.local);
        const remove = spyOn(fakeBrowser.storage.local, "remove").mockImplementation(
            async (keys) => {
                await released;
                await removeNow(keys);
            },
        );

        await choose(NEVER);
        await choose(afterDays(180));
        expect(await getRetentionDays()).toBe(90);

        release();
        await waitFor(() => {
            expect(select).toHaveTextContent(NEVER);
        });
        expect(await getRetentionDays()).toBeNull();
        remove.mockRestore();
    });

    test("shows an error when the choice cannot be saved", async () => {
        await setRetentionDays(90);
        const { select, choose } = await renderSettings();
        const save = spyOn(fakeBrowser.storage.local, "set").mockImplementation(() =>
            Promise.reject(new Error("full")),
        );

        await choose(afterDays(180));

        expect(await screen.findByRole("alert")).toHaveTextContent(
            t("settings_retention_saveError"),
        );
        expect(select).toHaveTextContent(afterDays(90));
        save.mockRestore();
    });
});
