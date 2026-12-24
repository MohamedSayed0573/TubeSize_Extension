import { describe, expect, mock, test } from "bun:test";

import { FillSampleUsageButton } from "@pages/dashboard/overview/fillSampleUsageButton";
import { fakeBrowser } from "@webext-core/fake-browser";

import { addSiteUsage, getAllSiteUsage, getAllWatchHistory } from "@/db";
import { fillSampleUsage } from "@/entrypoints/background/devTools";
import { createUsageTracker } from "@/entrypoints/background/usage";
import { t } from "@/i18n/t";
import { onBackgroundMessage, toBackgroundResponse } from "@/messaging";

import { renderApp, screen, waitFor } from "../../render";
import { origin, setupDashboardDataActionsHarness } from "./helpers";

setupDashboardDataActionsHarness();

describe("FillSampleUsageButton", () => {
    test("fills an empty extension in one click, and asks before replacing existing usage", async () => {
        const tracker = createUsageTracker({ downloads: null });
        onBackgroundMessage("fillSampleUsage", () =>
            toBackgroundResponse(() => fillSampleUsage(tracker)),
        );
        const setError = mock<(value: React.SetStateAction<Error | undefined>) => void>();
        const { user, rerender } = renderApp(
            <FillSampleUsageButton hasUsage={false} setError={setError} />,
            { providers: "query" },
        );

        await user.click(screen.getByRole("button", { name: /Fill sample data/ }));
        await waitFor(async () => {
            expect(await getAllSiteUsage()).toHaveLength(90);
            expect(await getAllWatchHistory()).toHaveLength(90);
            expect(await fakeBrowser.action.getBadgeText({})).not.toBe("");
        });
        const sample = await getAllSiteUsage();

        await addSiteUsage({ [origin("https://real.example")]: 5 });
        rerender(<FillSampleUsageButton hasUsage setError={setError} />);
        await user.click(screen.getByRole("button", { name: /Fill sample data/ }));
        expect(await getAllSiteUsage()).not.toEqual(sample);

        await user.click(await screen.findByRole("button", { name: t("common_continue") }));
        await waitFor(async () => {
            expect(await getAllSiteUsage()).toEqual(sample);
        });
        expect(setError).not.toHaveBeenCalledWith(expect.any(Error));
    });
});
